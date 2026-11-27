import {
  fetchProblem,
  fetchSolves,
  makeNotification,
  parseWebhook,
  postNotification,
  RequestError,
  UserError,
} from "./notifications.js";

const ALARM = "solved-ac-poll";
const POLL_PERIOD_MINUTES = 0.5;
const DAY = 86_400_000;
const OVERLAP = 2 * DAY;
const DELIVERY_LIMIT = 12;
let lastTask = Promise.resolve();

function runSerially(task) {
  const result = lastTask.then(task);
  lastTask = result.catch(() => {});
  return result;
}

function reportInBackground(promise) {
  promise.catch(() => console.warn("풀이 알림의 백그라운드 작업을 완료하지 못했습니다."));
}

function canPoll(config) {
  return Boolean(config.account && config.webhooks.some((webhook) => webhook.enabledSince !== null));
}

async function syncAlarm(config) {
  if (!canPoll(config)) {
    await chrome.alarms.clear(ALARM);
  } else if ((await chrome.alarms.get(ALARM))?.periodInMinutes !== POLL_PERIOD_MINUTES) {
    await chrome.alarms.create(ALARM, { periodInMinutes: POLL_PERIOD_MINUTES });
  }
}

async function loadState() {
  const { config = { account: null, webhooks: [] }, monitor = null } = await chrome.storage.local.get(["config", "monitor"]);
  return { config, monitor };
}

function newMonitor(handle) {
  return {
    handle,
    since: Date.now(),
    lastScan: null,
    lastChecked: null,
    lastDelivered: null,
    apiError: null,
    webhookErrors: {},
    knownProblems: [],
    outbox: [],
  };
}

function saveAccount(config, data) {
  const handle = data.handle.trim();
  const clientId = data.clientId.trim();
  const secretInput = data.clientSecret.trim();
  const clientSecret = secretInput || (clientId === config.account?.clientId ? config.account.clientSecret : "");
  if (!handle || handle.length > 64 || /[\/\\\s]/u.test(handle) || handle === "." || handle === "..") {
    throw new UserError("solved.ac 핸들을 확인해 주세요.");
  }
  if (!clientId || !clientSecret || /[^\x21-\x7E]/.test(clientId + clientSecret)) {
    throw new UserError("solved.ac API 앱의 Client ID와 Client Secret을 입력해 주세요.");
  }
  config.account = { handle, clientId, clientSecret };
}

function saveWebhook(config, data) {
  const name = data.name.trim();
  const existing = config.webhooks.find((item) => item.id === data.id);
  if (data.id && !existing) throw new UserError("수정할 웹후크가 삭제됐습니다.");
  if (!name || name.length > 60) throw new UserError("웹후크 이름을 60자 이내로 입력해 주세요.");

  const { url, destination } = parseWebhook(data.url.trim() || existing?.url || "");
  if (config.webhooks.some((item) => item.id !== data.id && item.destination === destination)) {
    throw new UserError("이미 등록된 디스코드 웹후크입니다.");
  }

  const sameUrl = existing?.url === url;
  const webhook = {
    id: sameUrl ? existing.id : crypto.randomUUID(),
    name,
    url,
    destination,
    enabledSince: existing?.enabledSince === null ? null : sameUrl ? existing.enabledSince : Date.now(),
  };
  if (existing) config.webhooks[config.webhooks.indexOf(existing)] = webhook;
  else config.webhooks.push(webhook);
}

function pruneOutbox(monitor, config) {
  const active = new Set(config.webhooks.filter((item) => item.enabledSince !== null).map((item) => item.id));
  for (const job of monitor.outbox) {
    job.targets = job.targets.filter((id) => active.has(id));
  }
  monitor.outbox = monitor.outbox.filter((job) => job.targets.length);
  monitor.webhookErrors = Object.fromEntries(
    Object.entries(monitor.webhookErrors).filter(([id]) => active.has(id)),
  );
}

async function updateSettings(message) {
  const { config, monitor } = await loadState();
  const data = message.data;
  let nextMonitor = monitor;
  switch (message.type) {
    case "save-account":
      saveAccount(config, data);
      if (nextMonitor?.handle !== config.account.handle) nextMonitor = null;
      if (nextMonitor) {
        nextMonitor.apiError = null;
        for (const job of nextMonitor.outbox) delete job.detailError;
      }
      break;
    case "save-webhook":
      saveWebhook(config, data);
      break;
    case "toggle-webhook": {
      const item = config.webhooks.find((webhook) => webhook.id === data.id);
      if (!item) throw new UserError("웹후크가 삭제됐습니다.");
      item.enabledSince = item.enabledSince === null ? Date.now() : null;
      break;
    }
    case "delete-webhook":
      config.webhooks = config.webhooks.filter((item) => item.id !== data.id);
      break;
    default:
      throw new UserError("지원하지 않는 작업입니다.");
  }
  if (!nextMonitor && canPoll(config)) nextMonitor = newMonitor(config.account.handle);
  if (nextMonitor) pruneOutbox(nextMonitor, config);
  await chrome.storage.local.set({ config, monitor: nextMonitor });
  await syncAlarm(config);
}

function apiError(error) {
  let message = error instanceof UserError ? error.message : "solved.ac의 새 해결 기록을 확인하지 못했습니다.";
  let retryAt = error.retryAt ?? Date.now() + 60_000;
  if (error instanceof RequestError && [401, 403, 404].includes(error.status)) {
    message += " 앱 키와 solved.ac 핸들을 확인해 주세요.";
    retryAt = Date.now() + 5 * 60_000;
  }
  return { message, retryAt };
}

async function scan(config, monitor) {
  const now = Date.now();
  if (monitor.apiError?.retryAt > now) return;

  monitor.lastChecked = now;
  try {
    const from = new Date((monitor.lastScan ?? monitor.since) - OVERLAP).toISOString().slice(0, 10);
    const solves = await fetchSolves(config.account, from);
    const known = new Set(monitor.knownProblems);
    for (const solve of solves) {
      const { problemId, subId } = solve.problem;
      const key = JSON.stringify([problemId, subId]);
      if (known.has(key)) continue;
      known.add(key);
      if (solve.at <= monitor.since) continue;

      const targets = config.webhooks.filter((item) => item.enabledSince !== null && item.enabledSince <= solve.at)
        .map((item) => item.id);
      if (targets.length) monitor.outbox.push({ solve, targets, payload: null });
    }
    monitor.knownProblems = [...known];
    monitor.lastScan = now;
    monitor.apiError = null;
  } catch (error) {
    monitor.apiError = apiError(error);
  }
  await chrome.storage.local.set({ monitor });
}

function webhookError(error) {
  const invalid = error instanceof RequestError && error.status >= 400 && error.status < 500 && error.status !== 429;
  let message = error instanceof UserError ? error.message : "Discord 전송에 실패했습니다.";
  if (invalid) message += " 웹후크 주소와 채널 설정을 확인해 주세요.";
  return { message, retryAt: invalid ? null : error.retryAt ?? Date.now() + 60_000 };
}

async function deliver(config, monitor) {
  const webhooks = new Map(config.webhooks.map((item) => [item.id, item]));
  const deadline = Date.now() + 90_000;
  let attempts = 0;
  for (const job of [...monitor.outbox]) {
    if (attempts === DELIVERY_LIMIT || Date.now() >= deadline) return;
    const ready = job.targets.filter((id) => {
      const error = monitor.webhookErrors[id];
      return !error || (error.retryAt !== null && error.retryAt <= Date.now());
    });
    if (!ready.length) continue;
    if (!job.payload) {
      if (monitor.apiError?.retryAt > Date.now() || job.detailError?.retryAt > Date.now()) continue;
      try {
        const detail = await fetchProblem(config.account, job.solve.problem);
        job.payload = makeNotification(config.account.handle, job.solve, detail);
      } catch (error) {
        if (error instanceof RequestError && error.status === 404) {
          job.payload = makeNotification(config.account.handle, job.solve, { ...job.solve.preview, tags: null });
        } else {
          const failure = apiError(error);
          if ([401, 403, 429].includes(error.status)) monitor.apiError = failure;
          else job.detailError = failure;
          await chrome.storage.local.set({ monitor });
          continue;
        }
      }
      delete job.detailError;
      await chrome.storage.local.set({ monitor });
    }

    for (const id of ready) {
      if (attempts === DELIVERY_LIMIT || Date.now() >= deadline) return;
      attempts++;
      try {
        await postNotification(webhooks.get(id).url, job.payload);
        job.targets = job.targets.filter((target) => target !== id);
        if (!job.targets.length) monitor.outbox = monitor.outbox.filter((item) => item !== job);
        delete monitor.webhookErrors[id];
        monitor.lastDelivered = Date.now();
      } catch (error) {
        monitor.webhookErrors[id] = webhookError(error);
      }
      await chrome.storage.local.set({ monitor });
    }
  }
}

async function poll() {
  const { config, monitor } = await loadState();
  if (!canPoll(config)) throw new UserError("solved.ac 계정과 활성 웹후크를 먼저 등록해 주세요.");
  const state = monitor?.handle === config.account.handle ? monitor : newMonitor(config.account.handle);
  await scan(config, state);
  await deliver(config, state);
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || typeof message?.type !== "string") return false;
  const task = message.type === "poll" ? poll : () => updateSettings(message);
  runSerially(task).then(
    () => respond({ ok: true }),
    (error) => {
      respond({ ok: false, error: error instanceof UserError ? error.message : "작업을 완료하지 못했습니다." });
    },
  );
  return true;
});

chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name === ALARM) reportInBackground(runSerially(poll));
});

chrome.action.onClicked.addListener(() => {
  reportInBackground(chrome.runtime.openOptionsPage());
});

reportInBackground(runSerially(async () => {
  await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  const { config } = await loadState();
  await syncAlarm(config);
}));

chrome.runtime.onStartup.addListener(() => {
  reportInBackground(runSerially(async () => {
    const { config } = await loadState();
    if (canPoll(config)) await poll();
  }));
});

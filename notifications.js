const SOLVED_AC = "https://solved.ac";
const WEBHOOK_HOSTS = new Set(["discord.com", "discordapp.com", "canary.discord.com", "ptb.discord.com"]);
const TIERS = [
  ["Bronze", 0xad5600],
  ["Silver", 0x7e9bb7],
  ["Gold", 0xec9a00],
  ["Platinum", 0x27e2a4],
  ["Diamond", 0x00b4fc],
  ["Ruby", 0xff0062],
];
const DIVISIONS = ["V", "IV", "III", "II", "I"];

export class UserError extends Error {}

export class RequestError extends UserError {
  constructor(service, status, retryAt) {
    const code = status ? ` (HTTP ${status})` : "";
    super(`${service} 요청에 실패했습니다${code}.`);
    this.status = status;
    this.retryAt = retryAt;
  }
}

export function parseWebhook(input) {
  let url;
  try {
    url = new URL(input.trim());
  } catch {
    throw new UserError("Discord 웹후크 URL을 입력해 주세요.");
  }

  const path = url.pathname.match(/^\/api\/(?:v\d+\/)?webhooks\/(\d{17,20})\/([A-Za-z0-9_.-]+)\/?$/);
  const threads = url.searchParams.getAll("thread_id");
  const thread = threads[0] ?? "";
  if (url.protocol !== "https:" || !WEBHOOK_HOSTS.has(url.hostname) || url.port ||
      url.username || url.password || url.hash || !path || threads.length > 1 ||
      (threads.length && !/^\d{17,20}$/.test(thread)) ||
      [...url.searchParams.keys()].some((key) => key !== "thread_id" && key !== "wait")) {
    throw new UserError("Discord 웹후크 URL 형식을 확인해 주세요.");
  }

  const [, webhookId, token] = path;
  const endpoint = new URL(`https://discord.com/api/v10/webhooks/${webhookId}/${token}`);
  if (thread) endpoint.searchParams.set("thread_id", thread);
  return { url: endpoint.href, destination: `${webhookId}/${thread}` };
}

async function request(url, service, options = {}) {
  let response;
  try {
    response = await fetch(url, {
      ...options,
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new RequestError(service, 0, Date.now() + 60_000);
  }
  if (response.ok) return response;

  const now = Date.now();
  let retryAt = now + 60_000;
  if (response.status === 429) {
    const header = response.headers.get("Retry-After");
    const seconds = header === null ? NaN : Number(header);
    const date = Date.parse(header ?? "");
    if (Number.isFinite(seconds)) retryAt = now + Math.max(1, seconds) * 1000;
    else if (Number.isFinite(date)) retryAt = Math.max(now + 1000, date);
    else if (service === "Discord") {
      const body = await response.json().catch(() => null);
      if (Number.isFinite(body?.retry_after)) retryAt = now + Math.max(1, body.retry_after) * 1000;
    }
  }
  throw new RequestError(service, response.status, retryAt);
}

async function solvedRequest(path, query, account) {
  const endpoint = new URL(`/api/v4/${path}`, SOLVED_AC);
  endpoint.search = query.toString();
  const response = await request(endpoint, "solved.ac", {
    headers: {
      "Accept": "application/json",
      "x-client-id": account.clientId,
      "x-client-secret": account.clientSecret,
    },
  });
  try {
    return await response.json();
  } catch {
    throw new UserError("solved.ac 응답을 읽을 수 없습니다.");
  }
}

export async function fetchSolves(account, from) {
  const path = `users/${encodeURIComponent(account.handle)}/activity/feed`;
  const query = new URLSearchParams({ from, limit: "500" });
  const cursors = new Set();
  const solves = [];
  do {
    const page = await solvedRequest(path, query, account);
    if (!Array.isArray(page?.events)) throw new UserError("solved.ac 활동 피드 형식이 올바르지 않습니다.");
    for (const event of page.events) {
      if (event.type !== "solved" || !event.problem) continue;
      const at = Date.parse(event.occurredAt);
      const { problemId, subId } = event.problem;
      if (!Number.isFinite(at) || !Number.isSafeInteger(problemId) || problemId <= 0) {
        throw new UserError("solved.ac 해결 이벤트의 시각 또는 문제 번호를 읽을 수 없습니다.");
      }
      solves.push({
        at,
        problem: { problemId, subId: subId ?? "" },
        preview: { titles: event.problem.titles ?? [], level: event.problem.level },
      });
    }
    if (!page.nextCursor) break;
    if (typeof page.nextCursor !== "string" || cursors.has(page.nextCursor)) {
      throw new UserError("solved.ac 활동 피드의 다음 페이지를 읽을 수 없습니다.");
    }
    cursors.add(page.nextCursor);
    query.set("before", page.nextCursor);
  } while (true);

  return solves.sort((a, b) => a.at - b.at);
}

export async function fetchProblem(account, problem) {
  const query = new URLSearchParams();
  if (problem.subId) query.set("sub", problem.subId);
  const detail = await solvedRequest(`problems/${problem.problemId}`, query, account);
  if (!Array.isArray(detail?.titles) || !Array.isArray(detail.tags)) {
    throw new UserError("solved.ac 문제 상세 형식이 올바르지 않습니다.");
  }
  return detail;
}

function truncate(text, limit) {
  if (text.length <= limit) return text;
  return text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "") + "…";
}

function tagSpoiler(tags) {
  if (tags === null) return "||조회할 수 없음||";
  const keys = [...new Set(tags.map((tag) => tag.key).filter(Boolean))];
  const text = keys.join(", ") || "없음";
  const escaped = text.replace(/[\\|*_~<>\[\]\x60]/g, "\\$&");
  return "||" + truncate(escaped, 1020) + "||";
}

function tier(level) {
  if (!Number.isInteger(level) || level < 1 || level > 30) return ["Unrated", 0x7a7f8b];

  const [name, color] = TIERS[Math.floor((level - 1) / 5)];
  return [`${name} ${DIVISIONS[(level - 1) % 5]}`, color];
}

function problemLink(problem, ojLinks) {
  const originals = new Set();
  for (const link of ojLinks ?? []) {
    try {
      const url = new URL(link.url);
      if (url.protocol === "https:" && !url.username && !url.password) originals.add(url.href);
    } catch {
      // Some problems have no usable original link.
    }
  }
  if (originals.size === 1) return originals.values().next().value;
  return `${SOLVED_AC}/ko/p/${encodeURIComponent(`${problem.problemId}${problem.subId}`)}`;
}

export function makeNotification(handle, solve, detail) {
  const titles = detail.titles;
  const title = titles.find((entry) => entry.language === "ko")?.title ??
    titles.find((entry) => entry.isOriginal)?.title ?? titles[0]?.title ?? "제목 없음";
  const [difficulty, color] = tier(detail.level);
  const { problem } = solve;
  const suffix = problem.subId;
  const count = detail.solvedUserCount;
  const solvedUsers = Number.isSafeInteger(count) && count >= 0
    ? count.toLocaleString("ko-KR") + "명"
    : "조회할 수 없음";

  return {
    allowed_mentions: { parse: [] },
    embeds: [{
      author: { name: handle },
      title: truncate(`[${difficulty}] #${problem.problemId}${suffix}: ${title}`, 256),
      url: problemLink(problem, detail.ojLinks),
      color,
      fields: [
        { name: "해결 시각", value: `<t:${Math.floor(solve.at / 1000)}:F>` },
        { name: "맞힌 사람 수", value: solvedUsers },
        { name: "태그", value: tagSpoiler(detail.tags) },
      ],
    }],
  };
}

export async function postNotification(webhookUrl, payload) {
  const endpoint = new URL(webhookUrl);
  endpoint.searchParams.set("wait", "true");
  await request(endpoint, "Discord", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

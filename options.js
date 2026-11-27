const byId = (id) => document.getElementById(id);
const accountForm = byId("account-form");
const webhookForm = byId("webhook-form");
const webhookList = byId("webhook-list");
const webhookTemplate = byId("webhook-row");
const pollButton = byId("poll");
const cancelEdit = byId("cancel-edit");
const formatter = new Intl.DateTimeFormat("ko-KR", { dateStyle: "short", timeStyle: "short" });

let config = { account: null, webhooks: [] };
let monitor = null;
let editingId = null;
let busy = false;

function showFeedback(elementId, text, error = false) {
  const element = byId(elementId);
  element.textContent = text;
  element.classList.toggle("error", error);
}

function showError(element, message) {
  element.hidden = !message;
  element.textContent = message ?? "";
}

function renderAccount() {
  byId("handle").value = config.account?.handle ?? "";
  byId("client-id").value = config.account?.clientId ?? "";
  const input = byId("client-secret");
  input.value = "";
  input.required = !config.account;
  input.placeholder = config.account ? "저장됨 · 변경할 때만 입력" : "";
}

function editWebhook(webhook = null) {
  editingId = webhook?.id ?? null;
  const heading = webhook ? "웹후크 수정" : "웹후크 추가";
  byId("webhook-form-heading").textContent = heading;
  byId("save-webhook").textContent = webhook ? "변경 저장" : heading;
  byId("webhook-name").value = webhook?.name ?? "";
  const input = byId("webhook-url");
  input.value = "";
  input.required = !webhook;
  input.placeholder = webhook ? "저장됨 · 변경할 때만 입력" : "https://discord.com/api/webhooks/…";
  cancelEdit.hidden = !webhook;
  showFeedback("webhook-feedback", "");
  if (webhook) byId("webhook-name").focus();
}

function renderWebhooks() {
  const rows = config.webhooks.map((webhook) => {
    const row = webhookTemplate.content.firstElementChild.cloneNode(true);
    row.dataset.id = webhook.id;
    row.querySelector(".webhook-name").textContent = webhook.name;
    const enabled = webhook.enabledSince !== null;
    row.querySelector(".webhook-status").textContent = enabled ? "켜짐" : "꺼짐";
    const toggle = row.querySelector(".toggle-webhook");
    toggle.textContent = enabled ? "끄기" : "켜기";
    toggle.setAttribute("aria-label", `${webhook.name} ${toggle.textContent}`);
    toggle.addEventListener("click", () => {
      perform("toggle-webhook", { id: webhook.id }, "webhook-feedback", enabled ? "웹후크를 껐습니다." : "웹후크를 켰습니다.");
    });

    const edit = row.querySelector(".edit-webhook");
    edit.setAttribute("aria-label", `${webhook.name} 수정`);
    edit.addEventListener("click", () => editWebhook(webhook));

    const remove = row.querySelector(".delete-webhook");
    remove.setAttribute("aria-label", `${webhook.name} 삭제`);
    remove.addEventListener("click", async () => {
      if (await perform("delete-webhook", { id: webhook.id }, "webhook-feedback", "웹후크를 삭제했습니다.")) {
        if (editingId === webhook.id) {
          editWebhook();
          showFeedback("webhook-feedback", "웹후크를 삭제했습니다.");
        }
      }
    });
    return row;
  });
  webhookList.replaceChildren(...rows);
  byId("webhook-empty").hidden = Boolean(rows.length);
}

function renderStatus() {
  const ready = Boolean(config.account && config.webhooks.some((item) => item.enabledSince !== null));
  let text = "solved.ac 계정과 웹후크 설정이 필요합니다.";
  if (config.account && !ready) text = "활성 웹후크가 필요합니다.";
  if (ready) {
    text = monitor?.lastChecked ? `마지막 갱신 ${formatter.format(monitor.lastChecked)}` : "첫 갱신을 기다리는 중입니다.";
    if (monitor?.lastDelivered) text += ` · 마지막 전송 ${formatter.format(monitor.lastDelivered)}`;
    const pending = monitor?.outbox.reduce((count, job) => count + job.targets.length, 0) ?? 0;
    if (pending) text += ` · 대기 ${pending}건`;
  }

  byId("status").textContent = text;
  const detailError = monitor?.outbox.find((job) => job.detailError)?.detailError;
  showError(byId("api-error"), ready ? monitor?.apiError?.message ?? detailError?.message : null);
  for (const row of webhookList.children) {
    const message = monitor?.webhookErrors[row.dataset.id]?.message;
    showError(row.querySelector(".webhook-error"), message);
  }
  for (const control of document.querySelectorAll("form button, form input, .webhook-actions button")) {
    control.disabled = busy;
  }
  pollButton.disabled = busy || !ready;
  pollButton.textContent = busy ? "작업 중…" : "갱신";
}

async function perform(type, data, feedback, success) {
  if (busy) return false;
  showFeedback(feedback, "");
  busy = true;
  renderStatus();
  try {
    const reply = await chrome.runtime.sendMessage({ type, data });
    if (!reply?.ok) {
      showFeedback(feedback, reply?.error ?? "작업을 완료하지 못했습니다.", true);
      return false;
    }
    showFeedback(feedback, success);
    return true;
  } catch {
    showFeedback(feedback, "확장 프로그램에 연결하지 못했습니다. 설정 페이지를 다시 열어 주세요.", true);
    return false;
  } finally {
    busy = false;
    renderStatus();
  }
}

accountForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(accountForm));
  if (await perform("save-account", data, "account-feedback", "계정을 저장했습니다.")) {
    const result = await chrome.storage.local.get("config");
    config = result.config;
    renderAccount();
  }
});

webhookForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = { ...Object.fromEntries(new FormData(webhookForm)), id: editingId };
  const message = editingId ? "웹후크를 수정했습니다." : "웹후크를 추가했습니다.";
  if (await perform("save-webhook", data, "webhook-feedback", message)) {
    editWebhook();
    showFeedback("webhook-feedback", message);
  }
});

cancelEdit.addEventListener("click", () => editWebhook());
pollButton.addEventListener("click", () => {
  perform("poll", null, "account-feedback", "");
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.config) {
    config = changes.config.newValue;
    renderWebhooks();
  }
  if (changes.monitor) monitor = changes.monitor.newValue;
  renderStatus();
});

try {
  const stored = await chrome.storage.local.get(["config", "monitor"]);
  config = stored.config ?? config;
  monitor = stored.monitor ?? null;
  renderAccount();
  renderWebhooks();
  renderStatus();
} catch {
  byId("status").textContent = "설정을 불러오지 못했습니다. 확장 프로그램을 다시 열어 주세요.";
}

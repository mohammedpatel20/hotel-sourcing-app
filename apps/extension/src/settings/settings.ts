// Settings page (extension origin): pick the local folder (needs a user gesture), re-grant permission,
// set the Client Portal origin (optional host permission requested for that origin only).
import { EXT_VERSION, PORTAL_ORIGIN_KEY } from "../config";
import { folderStatus, loadFolderHandle, saveFolderHandle } from "../lib/folder";
import { SW_TARGET, type InternalResponse } from "../lib/internal";
import { ACTIVITY_KEY, forwardActivity, type StoredActivity } from "../lib/activity";
import { createLogger } from "../log";

const log = createLogger("ext-settings");
forwardActivity("panel");
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

let engineRestarted = false;
/** What the offscreen engine sees. If the panel has access but the engine doesn't, restart the engine once. */
async function renderEngine(panelReady: boolean, restart = false) {
  const el = $("engine-folder");
  try {
    let r = (await chrome.runtime.sendMessage({ target: SW_TARGET, op: "engineFolder", restart })) as InternalResponse<{ folderReady: boolean }> | undefined;
    if (r?.ok && panelReady && !r.result.folderReady && !restart && !engineRestarted) {
      engineRestarted = true;
      r = (await chrome.runtime.sendMessage({ target: SW_TARGET, op: "engineFolder", restart: true })) as typeof r;
    }
    if (!r) { el.textContent = "unknown (reload the extension)"; el.className = "warn"; return; }
    if (!r.ok) { el.textContent = r.error.message; el.className = "warn"; return; }
    el.textContent = r.result.folderReady ? "✓ ready" : "✗ no access";
    el.className = r.result.folderReady ? "ok" : "bad";
  } catch (e) { el.textContent = (e as Error).message; el.className = "warn"; }
}

let folderOk: boolean | null = null;
let igOk: boolean | null = null;
function summary() {
  const todo = [folderOk === false ? "connect your folder" : "", igOk === false ? "log in to Instagram" : ""].filter(Boolean);
  const el = $("summary");
  el.textContent = todo.length ? `To do: ${todo.join(", then ")}.` : folderOk && igOk ? "✓ All set. Go back to the Hotels page." : "Checking…";
  el.className = `summary ${todo.length ? "warn" : folderOk && igOk ? "ok" : ""}`;
}

async function render(restartEngine = false) {
  $("version").textContent = EXT_VERSION;
  $("extid").textContent = chrome.runtime.id;
  const st = await folderStatus();
  $("folder-status").textContent = st.name
    ? st.ready ? `✓ ${st.name}` : `${st.name}: Chrome disconnected it. Your clips are safe; reconnect to copy them in.`
    : "no folder chosen";
  $("folder-status").className = st.ready ? "ok" : "warn";
  $("regrant").hidden = !st.name || st.ready;
  $("folder-tip").hidden = st.ready;
  $("pick").textContent = st.name ? "Choose another folder" : "Choose folder";
  $("pick").className = st.name ? "secondary" : "";
  folderOk = st.ready;
  summary();
  const web = await chrome.permissions.contains({ origins: ["https://*/*"] });
  $("web-status").textContent = web ? "✓ Allowed" : "Not allowed yet: accounts are then found through Instagram search only";
  $("web-status").className = web ? "ok" : "warn";
  $("web-allow").hidden = web;
  await renderEngine(st.ready, restartEngine);
  const portal = (await chrome.storage.local.get(PORTAL_ORIGIN_KEY))[PORTAL_ORIGIN_KEY];
  if (typeof portal === "string") {
    $<HTMLInputElement>("portal").value = portal;
    const granted = await chrome.permissions.contains({ origins: [`${portal}/*`] });
    $("portal-status").textContent = granted ? `Access granted to ${portal}` : `Access to ${portal} not granted; press Save`;
  }
}

$("pick").addEventListener("click", async () => {
  try {
    const h = await window.showDirectoryPicker({ id: "hsa-folder", mode: "readwrite" });
    await saveFolderHandle(h);
    log.info({ folder: h.name }, "folder chosen");
  } catch (e) {
    if ((e as Error).name !== "AbortError") log.error({ err: e }, "folder pick failed");
  }
  await render(true);
});

$("web-allow").addEventListener("click", async () => {
  const ok = await chrome.permissions.request({ origins: ["https://*/*"] });
  log.info({ granted: ok }, "website reading permission");
  await render();
});

$("regrant").addEventListener("click", async () => {
  const h = await loadFolderHandle();
  if (h) await h.requestPermission({ mode: "readwrite" });
  await render(true);
});

$("portal-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  let origin: string;
  try { origin = new URL($<HTMLInputElement>("portal").value).origin; } catch { $("portal-status").textContent = "Not a valid URL"; return; }
  if (!origin.startsWith("https://")) { $("portal-status").textContent = "Use an https:// URL"; return; }
  const granted = await chrome.permissions.request({ origins: [`${origin}/*`] });
  if (granted) await chrome.storage.local.set({ [PORTAL_ORIGIN_KEY]: origin });
  log.info({ origin, granted }, "portal origin saved");
  await render();
});

// ---------- Instagram login status ----------
type IgStatus = { loggedIn: boolean | null; challenge: boolean; verified?: boolean; detail?: string };
let igPoll: ReturnType<typeof setInterval> | null = null;

function showIg(st: IgStatus | null, err?: string) {
  const el = $("ig-status");
  el.className = "";
  igOk = err || !st || st.loggedIn === null ? null : st.loggedIn && !st.challenge && st.verified !== false;
  if (igOk === null) $("summary").textContent = folderOk === false ? "To do: connect your folder." : "Press “Check login” below.";
  else summary();
  if (err) { el.textContent = `could not check (${err})`; el.classList.add("warn"); return; }
  if (!st || st.loggedIn === null) { el.textContent = "unknown, press Check login"; el.classList.add("warn"); return; }
  if (st.challenge) { el.textContent = "Instagram wants a security check: solve it in the Instagram tab"; el.classList.add("warn"); return; }
  if (st.loggedIn && st.verified === false) {
    el.textContent = `Login cookie found, but Instagram did not accept the session: ${st.detail ?? "unknown"}. Log out and back in on Instagram.`;
    el.classList.add("warn");
    $<HTMLButtonElement>("ig-login").textContent = "Show Instagram tab";
    return;
  }
  el.textContent = st.loggedIn ? (st.verified ? "✓ Logged in (checked with Instagram)" : "✓ Logged in") : "✗ Not logged in. Press the button and log in there.";
  el.classList.add(st.loggedIn ? "ok" : "bad");
  $<HTMLButtonElement>("ig-login").textContent = st.loggedIn ? "Show Instagram tab" : "Open Instagram to log in";
  if (st.loggedIn && !st.challenge && igPoll) { clearInterval(igPoll); igPoll = null; }
}

async function igStatus(open: boolean): Promise<void> {
  try {
    const r = (await chrome.runtime.sendMessage({ target: SW_TARGET, op: "igStatus", open })) as InternalResponse<IgStatus> | undefined;
    if (!r) showIg(null, "extension needs a reload: chrome://extensions → reload on Hotel Sourcing");
    else if (r.ok) showIg(r.result);
    else showIg(null, r.error.message);
  } catch (e) { showIg(null, (e as Error).message); }
}

$("ig-check").addEventListener("click", async () => {
  const btn = $<HTMLButtonElement>("ig-check");
  btn.disabled = true;
  $("ig-status").textContent = "checking…";
  await igStatus(true);
  btn.disabled = false;
});

$("ig-login").addEventListener("click", async () => {
  const r = (await chrome.runtime.sendMessage({ target: SW_TARGET, op: "igShowTab" })) as InternalResponse<null> | undefined;
  if (!r || !r.ok) { showIg(null, r ? r.error.message : "extension needs a reload: chrome://extensions → reload on Hotel Sourcing"); return; }
  // Watch the tab until the login lands (stops itself once logged in, or after 10 minutes).
  if (igPoll) clearInterval(igPoll);
  const until = Date.now() + 10 * 60_000;
  igPoll = setInterval(() => { if (Date.now() > until && igPoll) { clearInterval(igPoll); igPoll = null; } void igStatus(false); }, 3000);
});

void igStatus(false);

// ---------- activity ----------
const CTX_LABEL: Record<string, string> = { engine: "engine", offscreen: "video/folder", panel: "panel" };
function renderActivity(list: StoredActivity[]) {
  const ol = $("activity");
  ol.replaceChildren();
  if (!list.length) { const li = document.createElement("li"); li.className = "muted"; li.textContent = "Nothing yet."; ol.append(li); return; }
  for (const e of [...list].reverse()) {
    const li = document.createElement("li");
    li.className = e.level;
    const t = document.createElement("span"); t.className = "t"; t.textContent = `${new Date(e.time).toLocaleTimeString()} ${CTX_LABEL[e.ctx] ?? e.ctx}`;
    const m = document.createElement("span"); m.className = "m"; m.textContent = e.msg;
    li.append(t, m);
    if (e.detail) { const d = document.createElement("span"); d.className = "d"; d.textContent = e.detail; li.append(d); }
    ol.append(li);
  }
}
const loadActivity = async () => {
  const v = (await chrome.storage.session.get(ACTIVITY_KEY))[ACTIVITY_KEY];
  renderActivity(Array.isArray(v) ? (v as StoredActivity[]) : []);
};
chrome.storage.session.onChanged.addListener((changes) => {
  const c = changes[ACTIVITY_KEY];
  if (c) renderActivity(Array.isArray(c.newValue) ? (c.newValue as StoredActivity[]) : []);
});
$("act-clear").addEventListener("click", () => void chrome.runtime.sendMessage({ target: SW_TARGET, op: "activityClear" }));
void loadActivity();
setInterval(() => void loadActivity(), 3000); // fallback if storage change events are missed

setInterval(() => void render(), 10_000); // Chrome can drop the folder permission at any time
document.addEventListener("visibilitychange", () => { if (!document.hidden) { void render(); void igStatus(false); } });
void render();

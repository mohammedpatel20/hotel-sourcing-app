// Settings page (extension origin): pick the local folder (needs a user gesture), re-grant permission,
// set the Client Portal origin (optional host permission requested for that origin only).
import { EXT_VERSION, PORTAL_ORIGIN_KEY } from "../config";
import { folderStatus, loadFolderHandle, saveFolderHandle } from "../lib/folder";
import { createLogger } from "../log";

const log = createLogger("ext-settings");
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

async function render() {
  $("version").textContent = EXT_VERSION;
  $("extid").textContent = chrome.runtime.id;
  const st = await folderStatus();
  $("folder-status").textContent = st.name
    ? `${st.name} — ${st.ready ? "ready" : st.permission === "prompt" ? "access needs re-granting" : "access denied"}`
    : "no folder chosen";
  $("regrant").hidden = !st.name || st.ready;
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
  await render();
});

$("regrant").addEventListener("click", async () => {
  const h = await loadFolderHandle();
  if (h) await h.requestPermission({ mode: "readwrite" });
  await render();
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

document.addEventListener("visibilitychange", () => { if (!document.hidden) void render(); });
void render();

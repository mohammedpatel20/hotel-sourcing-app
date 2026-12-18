// Extension activity feed: the service worker keeps the last entries of every context (its own, the offscreen
// engine's and the settings panel's) in chrome.storage.session; the settings panel shows them live.
// Offscreen documents have no chrome.storage, so non-SW contexts forward their entries to the SW.
import { onActivity, type ActivityEntry } from "../log";
import { SW_TARGET } from "./internal";

export const ACTIVITY_KEY = "activity";
const MAX = 200;
export type StoredActivity = ActivityEntry & { ctx: string };

/** Non-SW contexts: forward every entry to the service worker. */
export function forwardActivity(ctx: string) {
  onActivity((e) => void chrome.runtime.sendMessage({ target: SW_TARGET, op: "activity", entry: { ...e, ctx } }).catch(() => undefined));
}

/** Service worker: collect entries and persist them (batched). */
export function collectActivity() {
  let buf: StoredActivity[] = [];
  let loaded = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = async () => {
    timer = null;
    if (!loaded) {
      const prev = (await chrome.storage.session.get(ACTIVITY_KEY))[ACTIVITY_KEY];
      buf = [...(Array.isArray(prev) ? (prev as StoredActivity[]) : []), ...buf];
      loaded = true;
    }
    if (buf.length > MAX) buf = buf.slice(-MAX);
    await chrome.storage.session.set({ [ACTIVITY_KEY]: buf });
  };
  const add = (e: StoredActivity) => {
    buf.push(e);
    timer ??= setTimeout(() => void flush(), 250);
  };
  const clear = async () => {
    buf = [];
    loaded = true;
    await chrome.storage.session.set({ [ACTIVITY_KEY]: [] });
  };
  onActivity((e) => add({ ...e, ctx: "engine" }));
  return { add, clear };
}

// Extension logger: same shape as apps/webapp/src/lib/log.ts (structured, levels, bound context, redaction).
// Never use console.* directly in extension code; use createLogger(service).child({...}).
type Level = "debug" | "info" | "warn" | "error";
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
declare const __LOG_LEVEL__: string | undefined;
const MIN: Level = (typeof __LOG_LEVEL__ !== "undefined" && __LOG_LEVEL__ in ORDER ? __LOG_LEVEL__ : "debug") as Level;
const SECRET = /(cookie|authorization|apikey|api_key|password|secret|access_token|refresh_token|csrf|sessionid|^key$|Key$)/i;
/** Values that look like IG session material are scrubbed even inside strings. */
const SECRET_IN_TEXT = /(sessionid|csrftoken|ds_user_id|authorization)=([^;&\s]+)/gi;
/** Anthropic keys, bearer tokens and JWT-looking strings are masked wherever they appear. */
const TOKEN_IN_TEXT = /sk-ant-[A-Za-z0-9_-]+|Bearer\s+[^\s"',;]+|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]*)?/g;

export type Bindings = Record<string, unknown>;
export interface Logger {
  debug(obj: Bindings | string, msg?: string): void;
  info(obj: Bindings | string, msg?: string): void;
  warn(obj: Bindings | string, msg?: string): void;
  error(obj: Bindings | string, msg?: string): void;
  child(b: Bindings): Logger;
}

let sink: ((entry: Bindings) => void) | null = null;
export function setLogSink(fn: ((entry: Bindings) => void) | null) { sink = fn; }

export function redact(v: unknown, depth = 0): unknown {
  if (typeof v === "string") return v.replace(SECRET_IN_TEXT, "$1=[redacted]").replace(TOKEN_IN_TEXT, "[redacted]");
  if (v === null || typeof v !== "object") return v;
  if (depth > 5) return "[depth limit]";
  if (v instanceof Error) return { name: v.name, message: redact(v.message), stack: redact(v.stack) };
  if (Array.isArray(v)) return v.map((x) => redact(x, depth + 1));
  const out: Bindings = {};
  for (const [k, val] of Object.entries(v as Bindings)) {
    out[k] = SECRET.test(k) && !/tokens$/i.test(k) ? "[redacted]" : redact(val, depth + 1);
  }
  return out;
}

// ---------- activity feed (UI) ----------
// Every info+ entry also lands in a small in-memory ring that the UI shows as a live "Activity" log.
export interface ActivityEntry { id: number; time: string; level: Level; service: string; msg: string; detail: string }
const ACTIVITY_MAX = 300;
const HIDE = new Set(["time", "level", "service", "msg", "stack", "workerId"]);
let activitySeq = 0;
const activity: ActivityEntry[] = [];
const activityListeners = new Set<(e: ActivityEntry) => void>();
export function onActivity(fn: (e: ActivityEntry) => void): () => void { activityListeners.add(fn); return () => void activityListeners.delete(fn); }
export function recentActivity(): ActivityEntry[] { return activity.slice(); }
export function clearActivity() { activity.length = 0; }
/** Compact one-line rendering of an entry's fields (errors by message). */
export function activityDetail(entry: Bindings): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(entry)) {
    if (HIDE.has(k) || v === undefined || v === null) continue;
    const val = typeof v === "object" ? ((v as { message?: unknown }).message !== undefined ? String((v as { message?: unknown }).message) : JSON.stringify(v)) : String(v);
    parts.push(`${k}=${val.length > 300 ? `${val.slice(0, 300)}…` : val}`);
  }
  return parts.join(" · ");
}
function tapActivity(entry: Bindings) {
  const e: ActivityEntry = {
    id: ++activitySeq, time: String(entry.time), level: entry.level as Level, service: String(entry.service ?? ""),
    msg: String(entry.msg ?? ""), detail: activityDetail(entry),
  };
  activity.push(e);
  if (activity.length > ACTIVITY_MAX) activity.splice(0, activity.length - ACTIVITY_MAX);
  for (const l of activityListeners) l(e);
}

function make(base: Bindings): Logger {
  const emit = (level: Level) => (obj: Bindings | string, msg?: string) => {
    if (ORDER[level] < ORDER[MIN]) return;
    const fields = typeof obj === "string" ? {} : obj;
    const entry = redact({ time: new Date().toISOString(), level, ...base, ...fields, msg: typeof obj === "string" ? obj : msg }) as Bindings;
    // eslint-disable-next-line no-console
    (level === "error" ? console.error : level === "warn" ? console.warn : level === "debug" ? console.debug : console.info)(entry);
    if (sink && ORDER[level] >= ORDER.warn) sink(entry);
    if (ORDER[level] >= ORDER.info) tapActivity(entry);
  };
  return { debug: emit("debug"), info: emit("info"), warn: emit("warn"), error: emit("error"), child: (b) => make({ ...base, ...b }) };
}

export function createLogger(service: string): Logger { return make({ service }); }

/** Elapsed ms since a performance.now() mark, rounded. */
export const since = (t0: number) => Math.round(performance.now() - t0);

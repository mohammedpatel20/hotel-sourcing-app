// Browser logger following docs/CONTEXT.md logging standard (structured, levels, bound context, redaction).
// Never use console.* directly in app code; use createLogger(service).child({...}).
type Level = "debug" | "info" | "warn" | "error";
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const MIN: Level = (import.meta.env.VITE_LOG_LEVEL as Level | undefined) ?? (import.meta.env.DEV ? "debug" : "info");
const SECRET = /(cookie|authorization|apikey|api_key|password|secret|access_token|refresh_token|^key$|Key$)/i;
/** Anthropic keys, bearer tokens and JWT-looking strings (Supabase sessions) are masked inside any string value. */
const TOKEN_IN_TEXT = /sk-ant-[A-Za-z0-9_-]+|Bearer\s+[^\s"',;]+|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]*)?/g;

export type Bindings = Record<string, unknown>;
export interface Logger {
  debug(obj: Bindings | string, msg?: string): void;
  info(obj: Bindings | string, msg?: string): void;
  warn(obj: Bindings | string, msg?: string): void;
  error(obj: Bindings | string, msg?: string): void;
  child(b: Bindings): Logger;
}

/** Optional sink (e.g. upload error events to Supabase `events`). Set by the app after login. */
let sink: ((entry: Bindings) => void) | null = null;
export function setLogSink(fn: ((entry: Bindings) => void) | null) { sink = fn; }

export function redact(v: unknown, depth = 0): unknown {
  if (typeof v === "string") return v.replace(TOKEN_IN_TEXT, "[redacted]");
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

function make(base: Bindings): Logger {
  const emit = (level: Level) => (obj: Bindings | string, msg?: string) => {
    if (ORDER[level] < ORDER[MIN]) return;
    const fields = typeof obj === "string" ? {} : obj;
    const entry = redact({ time: new Date().toISOString(), level, ...base, ...fields, msg: typeof obj === "string" ? obj : msg }) as Bindings;
    // eslint-disable-next-line no-console
    (level === "error" ? console.error : level === "warn" ? console.warn : level === "debug" ? console.debug : console.info)(entry);
    if (sink && ORDER[level] >= ORDER.warn) sink(entry);
  };
  return { debug: emit("debug"), info: emit("info"), warn: emit("warn"), error: emit("error"), child: (b) => make({ ...base, ...b }) };
}

export function createLogger(service: string): Logger { return make({ service }); }

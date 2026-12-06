import pino, { type Logger, type LoggerOptions } from "pino";
import pretty from "pino-pretty";

export type { Logger };

export interface LogBindings {
  jobId?: string;
  jobType?: string;
  hotelId?: string;
  clipId?: string;
  runner?: string;
  [key: string]: unknown;
}

const SECRET_KEY = /cookie|authorization|password|passwd|secret|api[-_]?key|token|(^|[-_])key$|[a-z]Key$/i;
const ALLOW_KEYS = new Set(["dedupe_key", "dedupeKey", "p_dedupe_key", "storageKey"]);
export const REDACTED = "[REDACTED]";

/** True if a field with this name and value must be redacted. Numbers are never secrets (token counts). */
export function isSecretField(key: string, value: unknown): boolean {
  if (typeof value === "number" || typeof value === "boolean" || value == null) return false;
  if (ALLOW_KEYS.has(key)) return false;
  return SECRET_KEY.test(key);
}

/** Deep-copy with secrets replaced. Errors are left to pino's err serializer. */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || typeof value !== "object" || value instanceof Error) return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = isSecretField(k, v) ? REDACTED : redact(v, depth + 1);
  }
  return out;
}

/**
 * createLogger("worker", { runner: "cloud" }).
 * LOG_LEVEL (default debug), LOG_PRETTY=1 for human output, otherwise JSON lines.
 */
export function createLogger(service: string, bindings: LogBindings = {}): Logger {
  const options: LoggerOptions = {
    level: process.env.LOG_LEVEL ?? "debug",
    base: { service, ...(redact(bindings) as object) },
    timestamp: pino.stdTimeFunctions.isoTime,
    serializers: { err: (e: unknown) => redact(pino.stdSerializers.err(e as Error)) },
    formatters: {
      level: (label) => ({ level: label }),
      bindings: (b) => redact(b) as Record<string, unknown>,
      log: (o) => redact(o) as Record<string, unknown>,
    },
  };
  const logger =
    process.env.LOG_PRETTY === "1"
      ? pino(options, pretty({ sync: true, colorize: true, translateTime: "SYS:HH:MM:ss.l", ignore: "pid,hostname" }))
      : pino(options);
  // pino does not run formatters.bindings on child bindings; redact them here.
  // Re-apply on every returned child so grandchildren keep parent bindings and level.
  // pino children use their parent as prototype, so capture pino's own (unbound) child once
  // and call it on the right logger each time.
  const pinoChild = logger.child as unknown as (this: Logger, b: LogBindings, o?: pino.ChildLoggerOptions) => Logger;
  return withRedactingChild(logger, pinoChild);
}

function withRedactingChild(
  l: Logger,
  pinoChild: (this: Logger, b: LogBindings, o?: pino.ChildLoggerOptions) => Logger,
): Logger {
  l.child = ((b: LogBindings, o?: pino.ChildLoggerOptions) =>
    withRedactingChild(pinoChild.call(l, redact(b) as LogBindings, o), pinoChild)) as unknown as Logger["child"];
  return l;
}

/**
 * Run fn, log `msg` with durationMs at info on success, at error (with err) on failure, then rethrow.
 * `fields` are merged into both log lines.
 */
export async function withTiming<T>(
  logger: Logger,
  msg: string,
  fn: () => Promise<T> | T,
  fields: Record<string, unknown> = {},
): Promise<T> {
  const t0 = performance.now();
  try {
    const result = await fn();
    logger.info({ ...fields, durationMs: Math.round(performance.now() - t0) }, msg);
    return result;
  } catch (err) {
    logger.error({ ...fields, err, durationMs: Math.round(performance.now() - t0) }, `${msg} failed`);
    throw err;
  }
}

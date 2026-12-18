import type { BridgeError, BridgeErrorCode } from "@hsa/ig-bridge";
import { IG_BREAKER_S } from "./config";

const DEFAULT_RETRY: Record<BridgeErrorCode, { retryable: boolean; retryAfterS?: number }> = {
  BAD_REQUEST: { retryable: false },
  FORBIDDEN_ORIGIN: { retryable: false },
  NO_FOLDER: { retryable: false },
  IG_NO_TAB: { retryable: true, retryAfterS: 60 },
  IG_LOGGED_OUT: { retryable: true, retryAfterS: 600 },
  IG_CHALLENGE: { retryable: true, retryAfterS: IG_BREAKER_S },
  IG_RATE_LIMITED: { retryable: true, retryAfterS: IG_BREAKER_S },
  IG_NOT_FOUND: { retryable: false },
  PARSE_FAILED: { retryable: false },
  NOT_DOWNLOADED: { retryable: false },
  MEDIA_UNSUPPORTED: { retryable: false },
  SPEC_FAILED: { retryable: false },
  PORTAL_NO_TAB: { retryable: false },
  NO_PERMISSION: { retryable: false },
  INTERNAL: { retryable: true },
};

/** Typed failure thrown anywhere in the extension; converted to a BridgeError at the router. */
export class BridgeFailure extends Error {
  readonly retryable: boolean;
  readonly retryAfterS?: number;
  constructor(readonly code: BridgeErrorCode, message: string, opts: { retryable?: boolean; retryAfterS?: number; cause?: unknown } = {}) {
    super(message, { cause: opts.cause });
    this.name = "BridgeFailure";
    const d = DEFAULT_RETRY[code];
    this.retryable = opts.retryable ?? d.retryable;
    const after = opts.retryAfterS ?? (opts.retryable === false ? undefined : d.retryAfterS);
    if (after !== undefined) this.retryAfterS = after;
  }
}

export const fail = (code: BridgeErrorCode, message: string, opts?: ConstructorParameters<typeof BridgeFailure>[2]) =>
  new BridgeFailure(code, message, opts);

/** Map any thrown value to a contract BridgeError. */
export function toBridgeError(e: unknown): BridgeError {
  if (e instanceof BridgeFailure) {
    const out: BridgeError = { code: e.code, message: e.message.slice(0, 500), retryable: e.retryable };
    if (e.retryAfterS !== undefined) out.retryAfterS = e.retryAfterS;
    return out;
  }
  const name = (e as { name?: string } | null)?.name ?? "";
  const message = String((e as { message?: string } | null)?.message ?? e).slice(0, 500);
  if (name === "MediaError") {
    const code = (e as { code?: string }).code;
    if (code === "bad_segments") return { code: "BAD_REQUEST", message, retryable: false };
    return { code: "MEDIA_UNSUPPORTED", message, retryable: false }; // no_encoder | no_video | decode
  }
  if (name === "NotAllowedError" || name === "SecurityError") return { code: "NO_FOLDER", message, retryable: false };
  if (name === "NotSupportedError" || /unsupported|not supported/i.test(message)) return { code: "MEDIA_UNSUPPORTED", message, retryable: false };
  if (name === "ZodError") return { code: "BAD_REQUEST", message, retryable: false };
  return { code: "INTERNAL", message: message || "internal error", retryable: true };
}

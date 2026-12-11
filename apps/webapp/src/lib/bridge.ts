// Web app -> extension bridge client. One interface for the real extension and the mock (tests/demo).
import { PROTOCOL_VERSION, TIMEOUT_MS, parseResponse, type BridgeKind, type BridgeRequest, type BridgeResponse } from "@hsa/ig-bridge";
import { createLogger } from "./log";

const log = createLogger("bridge");

export type RequestOf<K extends BridgeKind> = Extract<BridgeRequest, { kind: K }>;
export interface Bridge {
  readonly mode: "extension" | "mock";
  call<K extends BridgeKind>(req: RequestOf<K>): Promise<BridgeResponse<K>>;
}

export class BridgeUnavailableError extends Error {}

/** Extension ID is fixed by the manifest `key` (see apps/extension). Override with VITE_EXTENSION_ID. */
export const EXTENSION_ID: string = import.meta.env.VITE_EXTENSION_ID || "fohmobnmgijkpiplkbppnbhgdpdncook";
export const APP_VERSION: string = import.meta.env.VITE_APP_VERSION ?? "0.1.0";
export { PROTOCOL_VERSION };

type ChromeRuntime = { sendMessage(id: string, msg: unknown, cb: (resp: unknown) => void): void; lastError?: { message?: string } };
function runtime(): ChromeRuntime | null {
  const c = (globalThis as { chrome?: { runtime?: ChromeRuntime } }).chrome;
  return c?.runtime?.sendMessage ? c.runtime : null;
}

export function createExtensionBridge(extId = EXTENSION_ID): Bridge {
  return {
    mode: "extension",
    call<K extends BridgeKind>(req: RequestOf<K>): Promise<BridgeResponse<K>> {
      const rt = runtime();
      if (!rt || !extId) return Promise.reject(new BridgeUnavailableError("extension not installed or not reachable"));
      const started = performance.now();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`bridge timeout: ${req.kind}`)), TIMEOUT_MS[req.kind]);
        rt.sendMessage(extId, req, (raw) => {
          clearTimeout(timer);
          if (rt.lastError || raw === undefined) {
            reject(new BridgeUnavailableError(rt.lastError?.message ?? "no response from extension"));
            return;
          }
          try {
            const resp = parseResponse(req.kind as K, raw);
            log.debug({ kind: req.kind, ok: resp.ok, durationMs: Math.round(performance.now() - started) }, "bridge call");
            resolve(resp);
          } catch (err) {
            log.error({ kind: req.kind, err }, "bridge response failed validation");
            reject(err);
          }
        });
      });
    },
  };
}

let current: Bridge | null = null;
/** App-wide bridge. Mock when VITE_BRIDGE=mock (tests, demo) — implemented in ./bridge-mock.ts (AIE). */
export async function getBridge(): Promise<Bridge> {
  if (current) return current;
  if (import.meta.env.VITE_BRIDGE === "mock") {
    const { createMockBridge } = await import("./bridge-mock");
    current = createMockBridge();
    // e2e hook (mock builds only): Playwright reads the calls the mock received (e.g. hotel.export names/CSV).
    (globalThis as { __hsaMockBridge?: Bridge }).__hsaMockBridge = current;
  } else {
    current = createExtensionBridge();
  }
  return current;
}
export function setBridgeForTests(b: Bridge | null) { current = b; }

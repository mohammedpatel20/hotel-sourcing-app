export type * from "./api";
import type { MediaApi } from "./api";
import { localChecks } from "./checks";
import { cut } from "./cut";
import { contactSheet, grabFrames, inspectSheet } from "./frames";
import { probe, sha256, specCheck, supportsH264Encode } from "./probe";

export { probe, grabFrames, contactSheet, localChecks, inspectSheet, cut, specCheck, supportsH264Encode, sha256 };
export { DEFAULT_LADDER_KBPS, DEFAULT_MAX_BYTES, DEFAULT_MAX_DURATION_S, normalizeSegments } from "./cut";
export { analyze, type Sample } from "./checks";
export { MediaError, crop916 } from "./util";

/** All functions as one object satisfying the contract. */
export const media: MediaApi = { probe, grabFrames, contactSheet, localChecks, inspectSheet, cut, specCheck, supportsH264Encode, sha256 };

/**
 * MV3 offscreen documents block `blob:` workers (extension CSP). mediabunny may spawn small helper workers; point it at
 * a bundled copy of `mediabunny/dist/bundles/mediabunny.worker.js` (e.g. `chrome.runtime.getURL("mediabunny.worker.js")`).
 * Call once before any other function.
 */
export function setMediabunnyWorkerUrl(url: string | URL): void {
  (globalThis as Record<symbol, unknown>)[Symbol.for("mediabunny:workerUrl")] = url;
}

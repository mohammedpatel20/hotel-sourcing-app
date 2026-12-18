// Internal messages service worker -> offscreen document (chrome.runtime.sendMessage inside the extension).
import type { BridgeError, BridgeRequest, BridgeResult } from "@hsa/ig-bridge";

export const OFFSCREEN_TARGET = "hsa-offscreen";
/** Settings panel -> service worker. */
export const SW_TARGET = "hsa-sw";

export type OffscreenKind = "ig.coverSheet" | "reel.inspect" | "clip.cut" | "clip.read" | "hotel.export" | "hotel.cleanupRaw";

export type DownloadResult = BridgeResult<"reel.download">;
export interface OffscreenOps {
  status: { req: Record<string, never>; res: { folderReady: boolean; folderName: string | null; webcodecsH264: boolean } };
  rawStatus: { req: { hotelId: string; code: string }; res: { present: false } | ({ present: true } & DownloadResult) };
  downloadRaw: { req: { hotelId: string; code: string; url: string; width: number | null; height: number | null; durationS: number | null }; res: DownloadResult };
  bridge: { req: Extract<BridgeRequest, { kind: OffscreenKind }>; res: unknown };
}
export type OffscreenOp = keyof OffscreenOps;

export interface OffscreenMessage<O extends OffscreenOp = OffscreenOp> { target: typeof OFFSCREEN_TARGET; op: O; payload: OffscreenOps[O]["req"] }
export type InternalResponse<T> = { ok: true; result: T } | { ok: false; error: BridgeError };

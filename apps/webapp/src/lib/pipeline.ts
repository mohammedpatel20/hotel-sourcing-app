// The ONLY place the UI touches the AIE pipeline (src/pipeline/index.ts): startPipeline(ctx), stopPipeline(),
// usePipelineStatus(), exportHotel(). If AIE's API changes, adjust here only.
// The pipeline (and with it the Anthropic SDK) is loaded with a dynamic import so it stays out of the entry chunk;
// the status hook reports "idle" until the module is there (it is requested on first use of the hook).
import { useEffect, useSyncExternalStore } from "react";
import type * as P from "../pipeline";
import { supabase } from "./supabase";

type PipelineModule = typeof P;
let mod: PipelineModule | null = null;
let loading: Promise<PipelineModule> | null = null;
const loadedListeners = new Set<() => void>();

function loadPipeline(): Promise<PipelineModule> {
  loading ??= import("../pipeline").then((m) => {
    mod = m;
    for (const l of loadedListeners) l();
    return m;
  });
  return loading;
}
const subscribeLoaded = (l: () => void) => {
  loadedListeners.add(l);
  return () => void loadedListeners.delete(l);
};

const IDLE_STATUS = {
  status: "idle", message: null, currentJob: null, counts: { done: 0, failed: 0, retried: 0 }, otherTab: false,
} as const satisfies Pick<P.PipelineStatus, "status" | "message" | "currentJob" | "counts" | "otherTab">;
const noopSubscribe = () => () => {};
const getIdle = () => IDLE_STATUS;
/** Same hook shape as P.usePipelineStatus (one useSyncExternalStore), so swapping it in after load keeps hook order. */
const useIdleStatus = () => useSyncExternalStore(noopSubscribe, getIdle, getIdle);

export interface UiPipelineStatus {
  /** loop active (any state but idle) */
  running: boolean;
  state: P.PipelineStatus["status"];
  /** short text for the status bar, e.g. "Instagram paused ... · scout_reels · 1a2b3c4d" */
  detail: string | null;
  otherTab: boolean;
  counts: P.PipelineStatus["counts"];
}

export function useUiPipelineStatus(): UiPipelineStatus {
  const m = useSyncExternalStore(subscribeLoaded, () => mod, () => mod);
  useEffect(() => void loadPipeline(), []);
  const s = (m ? m.usePipelineStatus : useIdleStatus)();
  const job = s.currentJob ? [s.currentJob.type, s.currentJob.hotelId?.slice(0, 8)].filter(Boolean).join(" · ") : "";
  const detail = [s.otherTab ? "running in another tab" : "", s.message ?? "", job].filter(Boolean).join(" · ") || null;
  return { running: s.status !== "idle", state: s.status, detail, otherTab: s.otherTab, counts: s.counts };
}

export const startPipeline = async (userId: string) => (await loadPipeline()).startPipeline({ supabase, userId });
export const stopPipeline = async () => (await loadPipeline()).stopPipeline();
/** Enqueues export_hotel (runs in the pipeline loop); returns the job id. */
export const exportHotel = async (hotelId: string) => (await loadPipeline()).exportHotel(supabase, hotelId);

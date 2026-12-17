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
  igPausedUntil: null, igReason: null, llmMode: "live",
} as const satisfies Pick<P.PipelineStatus, "status" | "message" | "currentJob" | "counts" | "otherTab" | "igPausedUntil" | "igReason" | "llmMode">;
const noopSubscribe = () => () => {};
const getIdle = () => IDLE_STATUS;
/** Same hook shape as P.usePipelineStatus (one useSyncExternalStore), so swapping it in after load keeps hook order. */
const useIdleStatus = () => useSyncExternalStore(noopSubscribe, getIdle, getIdle);

export interface UiPipelineStatus {
  /** loop active (any state but idle) */
  running: boolean;
  state: P.PipelineStatus["status"];
  message: string | null;
  job: { type: string; hotelId: string | null } | null;
  /** ISO; null = not paused */
  igPausedUntil: string | null;
  igReason: string | null;
  /** AI answers are placeholders (no key, or test setting) */
  aiTestMode: boolean;
  otherTab: boolean;
  counts: P.PipelineStatus["counts"];
}

export function useUiPipelineStatus(): UiPipelineStatus {
  const m = useSyncExternalStore(subscribeLoaded, () => mod, () => mod);
  useEffect(() => void loadPipeline(), []);
  const s = (m ? m.usePipelineStatus : useIdleStatus)();
  const running = s.status !== "idle";
  return {
    running, state: s.status, message: s.message, job: s.currentJob, igPausedUntil: s.igPausedUntil, igReason: s.igReason,
    aiTestMode: import.meta.env.VITE_LLM_MODE === "replay" || (running && s.llmMode === "replay"), otherTab: s.otherTab, counts: s.counts,
  };
}

export const startPipeline = async (userId: string) => (await loadPipeline()).startPipeline({ supabase, userId });
export const stopPipeline = async () => (await loadPipeline()).stopPipeline();
/** Enqueues export_hotel (runs in the pipeline loop); returns the job id. */
export const exportHotel = async (hotelId: string) => (await loadPipeline()).exportHotel(supabase, hotelId);

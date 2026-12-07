// The ONLY place the UI touches the AIE pipeline (src/pipeline/index.ts): startPipeline(ctx), stopPipeline(),
// usePipelineStatus(), exportHotel(). If AIE's API changes, adjust here only.
import * as P from "../pipeline";
import { supabase } from "./supabase";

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
  const s = P.usePipelineStatus();
  const job = s.currentJob ? [s.currentJob.type, s.currentJob.hotelId?.slice(0, 8)].filter(Boolean).join(" · ") : "";
  const detail = [s.otherTab ? "running in another tab" : "", s.message ?? "", job].filter(Boolean).join(" · ") || null;
  return { running: s.status !== "idle", state: s.status, detail, otherTab: s.otherTab, counts: s.counts };
}

export const startPipeline = (userId: string) => P.startPipeline({ supabase, userId });
export const stopPipeline = () => P.stopPipeline();
/** Enqueues export_hotel (runs in the pipeline loop); returns the job id. */
export const exportHotel = (hotelId: string) => P.exportHotel(supabase, hotelId);

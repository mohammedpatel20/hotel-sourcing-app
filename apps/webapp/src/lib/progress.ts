// Plain-language state of one hotel: where it is, what is happening, and the one thing the user can do next. Pure.
import type { HotelStatus, JobStatus, JobType } from "@hsa/shared/schemas";
import { countdown } from "./format";

export interface OpenJob { hotel_id: string | null; type: string; status: JobStatus; not_before: string | null; error: string | null }
export const STEPS = ["Find Instagram", "Get reels", "Download & cut", "Review", "Export"] as const;

export type NextAction = "start" | "run" | "retry" | "account" | "login" | "folder" | "review" | "export";
export interface Progress {
  /** index into STEPS of the current step; STEPS.length = finished */
  step: number;
  tone: "work" | "wait" | "you" | "done" | "bad";
  text: string;
  action: NextAction | null;
  /** the raw error behind `text`, for the Details line */
  error?: string;
}

const DOING: Record<JobType, string> = {
  find_account: "Looking for the hotel's Instagram account",
  list_reels: "Reading the hotel's reels on Instagram",
  scout_reels: "Choosing the best reels",
  download_reel: "Downloading a video from Instagram",
  inspect_and_cut: "Checking and cutting a clip",
  revise_clip: "Re-cutting a clip you sent back",
  export_hotel: "Saving approved clips to your folder",
};
export const doing = (type: string): string => DOING[type as JobType] ?? (type === "prepare_clip" ? "Preparing a clip on this computer" : "Working");

/** Technical job error -> one sentence a person can act on. */
export function explainError(e: string | null): string {
  const t = e ?? "";
  if (/IG_LOGGED_OUT/.test(t)) return "You are logged out of Instagram";
  if (/IG_CHALLENGE/.test(t)) return "Instagram wants you to confirm it's you";
  if (/IG_RATE_LIMITED/.test(t)) return "Instagram asked us to slow down";
  if (/daily budget/.test(t)) return "Today's safe Instagram limit is used up";
  if (/NO_FOLDER/.test(t)) return "Your folder is not connected";
  if (/IG_NO_TAB/.test(t)) return "The Instagram tab was closed";
  if (/reels exist on Instagram/.test(t)) return "The reels of this hotel are not on Instagram";
  if (/no reels found/.test(t)) return "No reels were found on this Instagram account";
  if (/reel\.download/.test(t)) return "A video could not be downloaded";
  if (/ig\.(profile|listReels)/.test(t)) return "This Instagram account could not be opened";
  if (/ig\.search/.test(t)) return "Instagram search did not answer";
  if (/extension unavailable|^\w*: bridge /.test(t)) return "The extension did not answer";
  if (/anthropic|llm|api key|credit/i.test(t)) return "The AI service returned an error";
  return "Something went wrong";
}

export interface HotelFacts {
  status: HotelStatus;
  clips_pending: number;
  clips_approved: number;
  clips_total: number;
}

const STEP_OF: Record<HotelStatus, number> = {
  new: 0, finding: 0, not_found: 0, listing: 1, scouting: 1, skipped: 1, sourcing: 2, reviewing: 3, no_usable_clips: 3, exporting: 4, exported: 5,
};
const STEP_OF_JOB: Partial<Record<string, number>> = { find_account: 0, list_reels: 1, scout_reels: 1, download_reel: 2, inspect_and_cut: 2, revise_clip: 2, export_hotel: 4 };
const IG_JOBS = new Set(["find_account", "list_reels", "download_reel"]);
const clips = (n: number) => `${n} clip${n === 1 ? "" : "s"}`;

export function hotelProgress(h: HotelFacts, jobs: OpenJob[], env: { running: boolean; folderReady: boolean; igLoggedOut?: boolean }, now = Date.now()): Progress {
  const step = STEP_OF[h.status];
  const running = jobs.find((j) => j.status === "running");
  const queued = jobs.filter((j) => j.status === "queued");
  const failed = jobs.filter((j) => j.status === "failed");

  if (running) return { step: STEP_OF_JOB[running.type] ?? step, tone: "work", text: `${doing(running.type)}…${h.clips_pending ? ` ${clips(h.clips_pending)} ready to review.` : ""}`, action: h.clips_pending ? "review" : null };
  if (queued.some((j) => j.type === "export_hotel") && !env.folderReady) return { step: 4, tone: "you", text: "Connect your folder to finish the export.", action: "folder" };
  const noAccount = !queued.length && failed.find((j) => /^(find_account|list_reels)$/.test(j.type) || /reels exist on Instagram/.test(j.error ?? ""));
  if (noAccount && h.status !== "exported") return { step: noAccount.type === "find_account" ? 0 : 1, tone: "you", text: `${explainError(noAccount.error)}. Paste the right account, or try again.`, action: "account", ...(noAccount.error ? { error: noAccount.error } : {}) };
  if (h.status === "exported" && h.clips_pending && !queued.length) return { step: 5, tone: "done", text: `Done. ${clips(h.clips_approved)} saved to your folder. ${h.clips_pending} more can still be reviewed.`, action: "review" };
  if (h.clips_pending) return { step: 3, tone: "you", text: `${clips(h.clips_pending)} ready for you to review.`, action: "review" };
  if (queued.length) {
    if (!env.running) return { step, tone: "wait", text: "Ready. Press Start to continue.", action: "start" };
    if (env.igLoggedOut && queued.some((j) => IG_JOBS.has(j.type))) return { step, tone: "you", text: "Log in to Instagram. Work then continues by itself.", action: "login" };
    const due = queued.map((j) => (j.not_before ? Date.parse(j.not_before) : 0));
    const next = Math.min(...due);
    if (next > now + 1000) {
      const j = queued[due.indexOf(next)]!;
      return { step, tone: "wait", text: `${explainError(j.error)}. Trying again in ${countdown(j.not_before!, now)}.`, action: "retry", ...(j.error ? { error: j.error } : {}) };
    }
    return { step, tone: "wait", text: "Waiting for its turn.", action: null };
  }
  if (h.status === "not_found") return { step: 0, tone: "you", text: "Couldn't find the Instagram account. Paste it here to continue.", action: "account" };
  if (failed.length) {
    const j = failed[0]!;
    return { step, tone: "bad", text: `${explainError(j.error)}.`, action: "retry", ...(j.error ? { error: j.error } : {}) };
  }
  if (h.status === "exported") return { step: 5, tone: "done", text: `Done. ${clips(h.clips_approved)} saved to your folder.`, action: null };
  if (h.status === "skipped") return { step, tone: "bad", text: "Not enough usable videos on this account. Is it the right one?", action: "account" };
  if (h.clips_approved) return { step: 4, tone: "you", text: `${clips(h.clips_approved)} approved. Ready to export.`, action: "export" };
  if (h.status === "no_usable_clips") return { step, tone: "bad", text: "No clip was approved and there are no more reels to try.", action: null };
  return { step, tone: "wait", text: "Not started yet.", action: "run" };
}

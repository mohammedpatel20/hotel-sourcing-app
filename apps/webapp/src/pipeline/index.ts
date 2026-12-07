// Public pipeline API for the UI (WEB-FE uses only these exports).
//   startPipeline({ supabase, userId, bridge? })  start the job loop in this tab (one runner per user across tabs)
//   stopPipeline()                                stop after the current job
//   usePipelineStatus()                           React hook: idle|running|paused-ig|no-extension|no-folder|error + job + counts
//   exportHotel(supabase, hotelId)                enqueue export_hotel (also exportHotel(hotelId) while the pipeline runs)
import { useSyncExternalStore } from "react";
import { APP_VERSION, getBridge, type Bridge } from "../lib/bridge";
import { createLogger } from "../lib/log";
import type { PipelineState } from "./breaker";
import { webHandlers } from "./handlers";
import { configureLlm, llmMode, type LlmMode } from "./llm";
import { PipelineRunner, type CurrentJob, type RunnerSnapshot } from "./loop";
import { loadReplayFixtures } from "./replay-fixtures";
import type { Db } from "./types";

export type { PipelineState, CurrentJob };
export type PipelineStatusValue = PipelineState;

export interface PipelineStatus {
  status: PipelineState;
  message: string | null;
  currentJob: CurrentJob | null;
  counts: { done: number; failed: number; retried: number };
  extension: boolean;
  folderReady: boolean;
  igLoggedIn: boolean | null;
  /** ISO; null = IG not paused */
  igPausedUntil: string | null;
  igReason: string | null;
  /** another tab of this user runs the pipeline; this one waits */
  otherTab: boolean;
  llmMode: LlmMode;
  workerId: string | null;
}

export interface PipelineContext {
  supabase: Db;
  userId: string;
  bridge?: Bridge;
}

const log = createLogger("pipeline");

const IDLE: PipelineStatus = {
  status: "idle", message: null, currentJob: null, counts: { done: 0, failed: 0, retried: 0 },
  extension: false, folderReady: false, igLoggedIn: null, igPausedUntil: null, igReason: null, otherTab: false,
  llmMode: "replay", workerId: null,
};
let status: PipelineStatus = IDLE;
const listeners = new Set<() => void>();
function setStatus(patch: Partial<PipelineStatus>) {
  status = { ...status, ...patch };
  for (const l of listeners) l();
}
function fromSnapshot(s: RunnerSnapshot): Partial<PipelineStatus> {
  return {
    status: s.state,
    message: s.message,
    currentJob: s.current,
    counts: s.counts,
    extension: s.readiness.extension,
    folderReady: s.readiness.folderReady,
    igLoggedIn: s.readiness.igLoggedIn,
    igPausedUntil: s.readiness.igPausedUntil > Date.now() ? new Date(s.readiness.igPausedUntil).toISOString() : null,
    igReason: s.igReason,
    otherTab: false,
  };
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export function getPipelineStatus(): PipelineStatus {
  return status;
}
export function usePipelineStatus(): PipelineStatus {
  return useSyncExternalStore(subscribe, getPipelineStatus, getPipelineStatus);
}

/** Stable per browser profile (workers row), falls back to a per-tab id when storage is blocked. */
function workerId(): string {
  try {
    const k = "hsa-worker-id";
    const v = localStorage.getItem(k);
    if (v) return v;
    const id = crypto.randomUUID();
    localStorage.setItem(k, id);
    return id;
  } catch {
    return crypto.randomUUID();
  }
}

/** LLM mode + key. Key lives in memory only (never logged / stored). Placeholder key => replay. */
async function setupLlm(supabase: Db): Promise<LlmMode> {
  let mode: LlmMode = import.meta.env.VITE_LLM_MODE === "replay" ? "replay" : "live";
  let apiKey: string | null = null;
  if (mode === "live") {
    const { data, error } = await supabase.from("app_secrets").select("value").eq("name", "anthropic_api_key").maybeSingle();
    if (error) throw new Error(`cannot read the Anthropic key: ${error.message}`);
    apiKey = (data as { value?: string } | null)?.value ?? null;
    if (!apiKey || apiKey === "replay-mode") {
      log.warn("no real Anthropic key in app_secrets; using LLM replay mode");
      mode = "replay";
      apiKey = null;
    }
  }
  configureLlm({ mode, apiKey, replay: mode === "replay" ? loadReplayFixtures() : new Map() });
  return llmMode();
}

let active: { abort: AbortController; done: Promise<void>; supabase: Db } | null = null;

export async function startPipeline(ctx: PipelineContext): Promise<void> {
  if (active) return;
  const abort = new AbortController();
  const holder = { abort, done: Promise.resolve(), supabase: ctx.supabase };
  active = holder;
  const wid = workerId();
  try {
    const bridge = ctx.bridge ?? (await getBridge());
    const mode = await setupLlm(ctx.supabase);
    setStatus({ ...IDLE, status: "running", llmMode: mode, workerId: wid });
    const runner = new PipelineRunner({
      supabase: ctx.supabase,
      bridge,
      userId: ctx.userId,
      workerId: wid,
      log: log.child({ userId: ctx.userId }),
      handlers: webHandlers,
      appVersion: APP_VERSION,
      browser: typeof navigator !== "undefined" ? navigator.userAgent.slice(0, 200) : undefined,
      onChange: (s) => {
        if (active === holder) setStatus(fromSnapshot(s));
      },
    });
    const run = () => runner.run(abort.signal);
    holder.done = runExclusive(`hsa-pipeline-${ctx.userId}`, abort.signal, run)
      .catch((err: unknown) => {
        log.error({ err }, "pipeline stopped with an error");
        setStatus({ status: "error", message: err instanceof Error ? err.message : String(err) });
      })
      .finally(() => {
        if (active === holder) {
          active = null;
          if (status.status !== "error") setStatus({ status: "idle", currentJob: null, message: null, otherTab: false });
        }
      });
  } catch (err) {
    active = null;
    log.error({ err }, "pipeline start failed");
    setStatus({ ...IDLE, status: "error", message: err instanceof Error ? err.message : String(err), workerId: wid });
  }
}

/** Web Locks: only one tab per user runs; others wait (status idle + otherTab) and take over when it closes. */
async function runExclusive(name: string, signal: AbortSignal, fn: () => Promise<void>): Promise<void> {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks;
  if (!locks) return fn();
  const got = await locks.request(name, { ifAvailable: true }, async (lock) => {
    if (!lock) return false;
    await fn();
    return true;
  });
  if (got || signal.aborted) return;
  setStatus({ status: "idle", otherTab: true, message: "Processing runs in another tab of this browser" });
  log.info("pipeline already running in another tab; waiting for the lock");
  try {
    await locks.request(name, { signal }, async () => {
      setStatus({ otherTab: false });
      await fn();
    });
  } catch (err) {
    if ((err as Error).name !== "AbortError") throw err;
  }
}

export async function stopPipeline(): Promise<void> {
  const a = active;
  if (!a) return;
  a.abort.abort();
  await a.done;
}

/** Enqueue export_hotel for a hotel the caller owns. Returns the job id. */
export async function exportHotel(supabase: Db, hotelId: string): Promise<string>;
export async function exportHotel(hotelId: string): Promise<string>;
export async function exportHotel(a: Db | string, b?: string): Promise<string> {
  const supabase = typeof a === "string" ? active?.supabase : a;
  const hotelId = typeof a === "string" ? a : b;
  if (!supabase || !hotelId) throw new Error("exportHotel(supabase, hotelId): no Supabase client (start the pipeline or pass one)");
  const { data, error } = await supabase.rpc("web_enqueue_job", { p_type: "export_hotel", p_payload: { hotelId }, p_dedupe_key: null }).maybeSingle();
  if (error) throw new Error(`export: ${error.message}`);
  const id = (data as { id?: string } | null)?.id ?? "";
  log.info({ hotelId, jobId: id }, "export_hotel enqueued");
  return id;
}

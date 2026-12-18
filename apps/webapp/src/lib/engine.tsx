// One place that knows whether processing is on and what blocks it. Remembers "on" across reloads.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useAuth } from "./auth";
import { useExtension } from "./extension";
import { startPipeline, stopPipeline, useUiPipelineStatus, type UiPipelineStatus } from "./pipeline";

const KEY = "hsa-processing";
const remember = (on: boolean) => { try { localStorage.setItem(KEY, on ? "on" : "off"); } catch { /* storage blocked */ } };
const wasOn = () => { try { return localStorage.getItem(KEY) === "on"; } catch { return false; } };

export interface Engine {
  status: UiPipelineStatus;
  running: boolean;
  /** the extension is missing or outdated: nothing can run */
  blocked: boolean;
  busy: boolean;
  folderReady: boolean;
  igLoggedOut: boolean;
  start(): Promise<void>;
  stop(): Promise<void>;
}
const Ctx = createContext<Engine | null>(null);

export function EngineProvider({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  const ext = useExtension();
  const status = useUiPipelineStatus();
  const [busy, setBusy] = useState(false);
  const uid = session?.user.id;
  const blocked = ext.state !== "ok" || ext.tooOld || ext.appTooOld;
  const running = status.running || status.otherTab;

  const start = useCallback(async () => {
    if (!uid) return;
    remember(true);
    if (blocked) return; // starts by itself once the extension answers
    setBusy(true);
    try { await startPipeline(uid); } finally { setBusy(false); }
  }, [uid, blocked]);
  const stop = useCallback(async () => {
    remember(false);
    setBusy(true);
    try { await stopPipeline(); } finally { setBusy(false); }
  }, []);

  useEffect(() => {
    if (uid && !blocked && wasOn()) void startPipeline(uid);
  }, [uid, blocked]);

  const folderReady = ext.hello?.folderReady ?? false;
  const igLoggedOut = ext.hello?.igLoggedIn === false || (status.igReason === "logged_out" && status.igPausedUntil !== null);
  const value = useMemo(() => ({ status, running, blocked, busy, folderReady, igLoggedOut, start, stop }), [status, running, blocked, busy, folderReady, igLoggedOut, start, stop]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useEngine(): Engine {
  const v = useContext(Ctx);
  if (!v) throw new Error("useEngine outside EngineProvider");
  return v;
}

/** Current time, updated every second (countdowns). */
export function useNow(ms = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

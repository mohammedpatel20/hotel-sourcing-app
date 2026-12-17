// Extension status: `hello` on load, when the page is shown again, every 3 s while something needs attention, else 10 s; compared against app_meta (min/latest extension version).
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import type { BridgeResult } from "@hsa/ig-bridge";
import { APP_VERSION, getBridge, PROTOCOL_VERSION } from "./bridge";
import { createLogger } from "./log";
import { getAppMeta } from "./data";
import { compareVersions } from "./format";
import type { AppMeta } from "./types";

const log = createLogger("extension-status");
/** Oldest extension this web app works with (own storage for clips, page fallbacks). */
const NEEDS_EXT = "0.2.2";

export type Hello = BridgeResult<"hello">;
export interface ExtensionState {
  /** checking = first hello in flight; missing = not installed / not reachable */
  state: "checking" | "ok" | "missing" | "error";
  hello: Hello | null;
  error: string | null;
  mode: "extension" | "mock" | null;
  meta: AppMeta | null;
  /** extension older than app_meta.min_ext_version (or protocol mismatch): block processing */
  tooOld: boolean;
  updateAvailable: boolean;
  appTooOld: boolean;
  refresh(): Promise<void>;
  openSettings(): Promise<void>;
  /** Instagram tab to the front (login page when logged out) */
  showInstagram(): Promise<void>;
}

const Ctx = createContext<ExtensionState | null>(null);

export function ExtensionProvider({ children, signedIn }: { children: ReactNode; signedIn: boolean }) {
  const [state, setState] = useState<ExtensionState["state"]>("checking");
  const [hello, setHello] = useState<Hello | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<ExtensionState["mode"]>(null);
  const [meta, setMeta] = useState<AppMeta | null>(null);

  const refresh = useCallback(async () => {
    const started = performance.now();
    try {
      const bridge = await getBridge();
      setMode(bridge.mode);
      const r = await bridge.call({ kind: "hello", appVersion: APP_VERSION });
      if (r.ok) {
        setHello(r.result);
        setState("ok");
        setError(null);
      } else {
        setState("error");
        setError(`${r.error.code}: ${r.error.message}`);
      }
      log.debug({ kind: "hello", ok: r.ok, durationMs: Math.round(performance.now() - started) }, "hello");
    } catch (e) {
      setHello(null);
      setState("missing");
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void refresh();
    const onShow = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", onShow);
    window.addEventListener("focus", onShow);
    return () => { document.removeEventListener("visibilitychange", onShow); window.removeEventListener("focus", onShow); };
  }, [refresh]);
  const allGood = state === "ok" && hello?.folderReady === true && hello.igLoggedIn !== false;
  useEffect(() => {
    const t = setInterval(() => void refresh(), allGood ? 10_000 : 3_000);
    return () => clearInterval(t);
  }, [refresh, allGood]);

  useEffect(() => {
    if (signedIn) void getAppMeta().then(setMeta);
    else setMeta(null);
  }, [signedIn]);

  const open = useCallback(async (kind: "openSettings" | "ig.showTab") => {
    try {
      const r = await (await getBridge()).call({ kind });
      if (!r.ok) setError(`${r.error.code}: ${r.error.message}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const openSettings = useCallback(() => open("openSettings"), [open]);
  const showInstagram = useCallback(() => open("ig.showTab"), [open]);

  const ext = hello?.extVersion ?? null;
  const tooOld = Boolean(hello && ((ext && compareVersions(ext, NEEDS_EXT) < 0) || (meta?.min_ext_version && ext && compareVersions(ext, meta.min_ext_version) < 0) || hello.protocol !== PROTOCOL_VERSION));
  const updateAvailable = Boolean(meta?.latest_ext_version && ext && compareVersions(ext, meta.latest_ext_version) < 0);
  const appTooOld = Boolean(meta?.min_app_version && compareVersions(APP_VERSION, meta.min_app_version) < 0);

  return (
    <Ctx.Provider value={{ state, hello, error, mode, meta, tooOld, updateAvailable, appTooOld, refresh, openSettings, showInstagram }}>
      {children}
    </Ctx.Provider>
  );
}

export function useExtension(): ExtensionState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useExtension outside ExtensionProvider");
  return v;
}

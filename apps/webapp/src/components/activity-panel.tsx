// Live "Activity" drawer above the status bar: every info/warn/error the app logs (pipeline steps, job start/done/fail,
// bridge calls, why processing is waiting). Fed by lib/log.ts' in-memory ring.
import { useEffect, useState, useSyncExternalStore } from "react";
import { clearActivity, onActivity, recentActivity, type ActivityEntry } from "../lib/log";
import { Button, cn } from "./ui";

let snapshot: ActivityEntry[] = recentActivity();
const listeners = new Set<() => void>();
onActivity(() => { snapshot = recentActivity(); for (const l of listeners) l(); });
const subscribe = (l: () => void) => { listeners.add(l); return () => void listeners.delete(l); };
const get = () => snapshot;

export function useActivity(): ActivityEntry[] {
  return useSyncExternalStore(subscribe, get, get);
}

const SERVICE_LABEL: Record<string, string> = { pipeline: "pipeline", bridge: "extension", "extension-status": "extension" };
const levelCls = { debug: "text-slate-400", info: "text-slate-800", warn: "text-amber-700", error: "text-rose-700" } as const;

export function ActivityPanel({ onClose }: { onClose(): void }) {
  const items = useActivity();
  const [errorsOnly, setErrorsOnly] = useState(false);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  const shown = [...items].reverse().filter((e) => !errorsOnly || e.level === "warn" || e.level === "error");
  return (
    <div className="fixed inset-x-0 bottom-10 z-30 mx-auto max-w-[1800px] px-3" data-testid="activity-panel">
      <div className="rounded-t-lg border border-b-0 border-slate-300 bg-white shadow-lg">
        <div className="flex items-center gap-2 border-b border-slate-200 px-3 py-1.5 text-xs">
          <span className="font-semibold">Activity in this browser</span>
          <span className="text-slate-500">newest first · {items.length} entries · extension details are in its side panel</span>
          <label className="ml-auto flex cursor-pointer items-center gap-1 text-slate-600">
            <input type="checkbox" checked={errorsOnly} onChange={(e) => setErrorsOnly(e.target.checked)} /> warnings/errors only
          </label>
          <Button size="sm" variant="outline" onClick={() => { clearActivity(); snapshot = []; for (const l of listeners) l(); }}>Clear</Button>
          <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close activity">✕</Button>
        </div>
        <ol className="max-h-[40vh] overflow-auto px-3 py-1 font-mono text-[11px] leading-snug">
          {shown.length === 0 && <li className="py-2 text-slate-400">Nothing yet. Start processing or run a step on the Hotels page.</li>}
          {shown.map((e) => (
            <li key={e.id} className="border-b border-slate-100 py-1 last:border-0">
              <span className="mr-2 text-slate-400">{new Date(e.time).toLocaleTimeString()}</span>
              <span className="mr-2 text-slate-500">{SERVICE_LABEL[e.service] ?? e.service}</span>
              <span className={cn("font-semibold", levelCls[e.level])}>{e.msg}</span>
              {e.detail && <span className="block break-words pl-4 text-slate-500">{e.detail}</span>}
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

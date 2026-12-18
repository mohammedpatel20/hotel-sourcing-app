import { ago, countdown } from "../lib/format";
import type { WorkerRow } from "../lib/types";
import { Badge } from "./ui";

const STALE_MS = 2 * 60 * 1000;

export function workerState(w: WorkerRow, now = Date.now()): "online" | "paused" | "offline" {
  if (!w.last_seen || now - new Date(w.last_seen).getTime() > STALE_MS) return "offline";
  if (w.ig_paused_until && new Date(w.ig_paused_until).getTime() > now) return "paused";
  return "online";
}

export function WorkerCard({ w, now }: { w: WorkerRow; now: number }) {
  const state = workerState(w, now);
  const tone = state === "online" ? "green" : state === "paused" ? "amber" : "red";
  const today = new Date(now).toISOString().slice(0, 10);
  const used = w.requests_day === today ? w.requests_today : 0;
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3" data-testid="worker-card">
      <div className="flex items-center gap-2">
        <span className="font-medium">{w.browser ?? "browser"}</span>
        <Badge tone={tone} data-testid="worker-state">{state}</Badge>
        <span className="ml-auto text-[11px] text-slate-400">ext {w.ext_version ?? "-"} · app {w.app_version ?? "-"}</span>
      </div>
      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
        <dt className="text-slate-500">Last seen</dt><dd>{ago(w.last_seen, now)}</dd>
        <dt className="text-slate-500">Instagram</dt><dd data-testid="ig-status">{(w.ig_status ?? "unknown").replaceAll("_", " ")}</dd>
        <dt className="text-slate-500">IG requests today</dt><dd className="tabular-nums" data-testid="ig-budget">{used} / {w.daily_budget}</dd>
        {state === "paused" && w.ig_paused_until && (<><dt className="text-slate-500">IG resumes in</dt><dd>{countdown(w.ig_paused_until, now)}</dd></>)}
      </dl>
      <div className="mt-2 h-1.5 overflow-hidden rounded bg-slate-200">
        <div className="h-full bg-slate-700" style={{ width: `${Math.min(100, (used / (w.daily_budget || 1)) * 100)}%` }} />
      </div>
    </div>
  );
}

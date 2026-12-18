"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { RotateCw } from "lucide-react";
import { toast } from "sonner";
import type { JobRow, JobStatus, RunnerRow } from "@hsa/shared/schemas";
import { api, ApiClientError } from "@/lib/api-client";
import { useResource } from "@/lib/ui/use-resource";
import { ago, countdown, runnerState } from "@/lib/ui/format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

const FILTERS: { key: string; label: string; match: (s: JobStatus) => boolean }[] = [
  { key: "attention", label: "Running / failed", match: (s) => s === "running" || s === "failed" },
  { key: "queued", label: "Queued", match: (s) => s === "queued" },
  { key: "done", label: "Done", match: (s) => s === "done" },
  { key: "all", label: "All", match: () => true },
];

const jobTone = { queued: "gray", running: "blue", done: "green", failed: "red" } as const;

function RunnerCard({ r, now }: { r: RunnerRow; now: number }) {
  const state = runnerState(r, now);
  const tone = state === "online" ? "green" : state === "paused" ? "amber" : "red";
  const budget = r.kind === "local" ? (r.daily_budget ?? 300) : null;
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3" data-testid="runner-card">
      <div className="flex items-center gap-2">
        <span className="font-medium">{r.id}</span>
        <Badge tone={tone} data-testid="runner-state">{state}</Badge>
        <span className="text-[11px] text-slate-400">{r.kind === "local" ? "IG runner" : "cloud"}</span>
      </div>
      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
        <dt className="text-slate-500">Last seen</dt><dd>{ago(r.last_seen, now)}</dd>
        {r.kind === "local" && (
          <>
            <dt className="text-slate-500">Requests today</dt>
            <dd className="tabular-nums">{r.requests_today} / {budget}</dd>
          </>
        )}
        {state === "paused" && r.paused_until && (
          <>
            <dt className="text-slate-500">Resumes in</dt><dd>{countdown(r.paused_until, now)}</dd>
            {r.pause_reason && <><dt className="text-slate-500">Reason</dt><dd>{r.pause_reason}</dd></>}
          </>
        )}
      </dl>
      {r.kind === "local" && (
        <div className="mt-2 h-1.5 overflow-hidden rounded bg-slate-200">
          <div className="h-full bg-slate-700" style={{ width: `${Math.min(100, (r.requests_today / (budget || 1)) * 100)}%` }} />
        </div>
      )}
    </div>
  );
}

export default function JobsPage() {
  const [filter, setFilter] = useState("attention");
  const [now, setNow] = useState(() => Date.now());
  const [retrying, setRetrying] = useState<string | null>(null);
  const jobs = useResource(() => api.listJobs({ limit: 200 }), [], ["jobs"]);
  const runners = useResource(() => api.listRunners(), [], ["runners"]);
  const costs = useResource(() => api.costs(), [], ["jobs"]);
  const costByHotel = new Map((costs.data?.costs ?? []).map((c) => [c.hotelId, c.costUsd]));

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, []);

  async function retry(j: JobRow) {
    setRetrying(j.id);
    try {
      await api.retryJob(j.id);
      toast.success(`Retry queued: ${j.type}`);
      await jobs.reload();
    } catch (e) {
      toast.error(e instanceof ApiClientError && e.code === "conflict" ? "Job is already queued or running" : e instanceof ApiClientError ? e.message : "Retry failed");
      void jobs.reload();
    } finally {
      setRetrying(null);
    }
  }

  const f = FILTERS.find((x) => x.key === filter)!;
  const list = (jobs.data?.jobs ?? []).filter((j) => f.match(j.status));
  const counts: Partial<Record<JobStatus, number>> = jobs.data?.counts ?? {};

  return (
    <div className="space-y-3">
      <section aria-label="Runners" className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {(runners.data?.runners ?? []).map((r) => <RunnerCard key={r.id} r={r} now={now} />)}
        {runners.data && runners.data.runners.length === 0 && (
          <div className="rounded-lg border border-dashed border-slate-300 bg-white p-3 text-slate-500">No runners have reported yet.</div>
        )}
        <div className="rounded-lg border border-dashed border-slate-300 bg-white p-3" data-testid="cost-card">
          <div className="font-medium">LLM cost</div>
          <p className="mt-1 text-lg font-semibold tabular-nums" data-testid="cost-total">
            {costs.data ? `$${costs.data.totalUsd.toFixed(2)}` : "-"}
          </p>
          <p className="text-[11px] text-slate-500">
            total over {costs.data?.costs.length ?? 0} hotel(s); per hotel shown in the jobs table
          </p>
        </div>
      </section>

      <div className="flex flex-wrap items-center gap-1.5">
        <h1 className="mr-2 text-sm font-semibold">Jobs</h1>
        {FILTERS.map((x) => (
          <button
            key={x.key}
            onClick={() => setFilter(x.key)}
            aria-pressed={filter === x.key}
            className={`cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium ${filter === x.key ? "bg-slate-900 text-white" : "bg-white text-slate-600 ring-1 ring-slate-300 hover:bg-slate-100"}`}
          >
            {x.label}
          </button>
        ))}
        <span className="ml-auto text-[11px] text-slate-500">
          {(["running", "queued", "failed", "done"] as const).map((s) => `${s} ${counts[s] ?? 0}`).join(" · ")}
        </span>
      </div>

      {jobs.error && <p role="alert" className="text-xs text-rose-600">{jobs.error.message}</p>}

      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full min-w-[720px] text-left text-xs">
          <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-2.5 py-1.5">Type</th>
              <th className="px-2.5 py-1.5">Status</th>
              <th className="px-2.5 py-1.5">Hotel</th>
              <th className="px-2.5 py-1.5 text-right">Hotel cost</th>
              <th className="px-2.5 py-1.5 text-right">Attempts</th>
              <th className="px-2.5 py-1.5">Updated</th>
              <th className="px-2.5 py-1.5">Error</th>
              <th className="px-2.5 py-1.5" />
            </tr>
          </thead>
          <tbody>
            {list.map((j) => (
              <tr key={j.id} data-testid="job-row" data-status={j.status} className="border-b border-slate-100 align-top last:border-0">
                <td className="px-2.5 py-1.5 font-mono">{j.type}</td>
                <td className="px-2.5 py-1.5"><Badge tone={jobTone[j.status]}>{j.status}</Badge></td>
                <td className="px-2.5 py-1.5">
                  {j.hotel_id ? <Link href={`/hotels/${j.hotel_id}`} className="text-blue-700 hover:underline">open</Link> : "-"}
                </td>
                <td className="px-2.5 py-1.5 text-right tabular-nums" data-testid="job-cost">
                  {j.hotel_id && costByHotel.has(j.hotel_id) ? `$${costByHotel.get(j.hotel_id)!.toFixed(2)}` : "-"}
                </td>
                <td className="px-2.5 py-1.5 text-right tabular-nums">{j.attempts}/{j.max_attempts}</td>
                <td className="px-2.5 py-1.5 text-slate-500">{ago(j.updated_at, now)}</td>
                <td className="max-w-[420px] px-2.5 py-1.5 text-rose-700">{j.error ? <span className="line-clamp-3 break-words">{j.error}</span> : ""}</td>
                <td className="px-2.5 py-1.5 text-right">
                  {(j.status === "failed" || j.status === "done") && (
                    <Button size="sm" variant="outline" disabled={retrying === j.id} onClick={() => void retry(j)}>
                      <RotateCw size={12} />Retry
                    </Button>
                  )}
                </td>
              </tr>
            ))}
            {!jobs.loading && list.length === 0 && (
              <tr><td colSpan={8} className="px-2.5 py-6 text-center text-slate-500">No jobs in this view.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

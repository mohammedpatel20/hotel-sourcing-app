import { useEffect, useState } from "react";
import { Link } from "react-router";
import type { JobStatus } from "@hsa/shared/schemas";
import { useAuth } from "../lib/auth";
import { listJobs, myWorkers, retryJob, userCosts, type JobWithHotel } from "../lib/data";
import { ago, usd } from "../lib/format";
import { useResource } from "../lib/use-resource";
import { jobTone } from "../components/badges";
import { WorkerCard } from "../components/worker-card";
import { useToast } from "../components/toast";
import { Badge, Button, cn, ErrorText } from "../components/ui";

const FILTERS: { key: string; label: string; match: (s: JobStatus) => boolean }[] = [
  { key: "attention", label: "Running / failed", match: (s) => s === "running" || s === "failed" },
  { key: "queued", label: "Queued", match: (s) => s === "queued" },
  { key: "done", label: "Done", match: (s) => s === "done" },
  { key: "all", label: "All", match: () => true },
];

export function JobsPage() {
  const { session, profile } = useAuth();
  const uid = session!.user.id;
  const toast = useToast();
  const [scope, setScope] = useState<"mine" | "all">("mine");
  const [filter, setFilter] = useState("attention");
  const [now, setNow] = useState(() => Date.now());
  const [retrying, setRetrying] = useState<string | null>(null);
  const jobs = useResource(() => listJobs({ scope, userId: uid }), [scope, uid], ["jobs"]);
  const workers = useResource(() => myWorkers(uid), [uid], ["workers"]);
  const costs = useResource(userCosts, [], []);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, []);

  async function retry(j: JobWithHotel) {
    setRetrying(j.id);
    try {
      await retryJob(j);
      toast.success(`Retry queued: ${j.type}`);
      await jobs.reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Retry failed");
    } finally {
      setRetrying(null);
    }
  }

  const f = FILTERS.find((x) => x.key === filter)!;
  const all = jobs.data ?? [];
  const list = all.filter((j) => f.match(j.status));
  const counts = all.reduce<Record<string, number>>((m, j) => ({ ...m, [j.status]: (m[j.status] ?? 0) + 1 }), {});
  const today = new Date(now).toISOString().slice(0, 10);
  const mine = (costs.data ?? []).filter((c) => c.user_id === uid);
  const myToday = mine.filter((c) => c.day.startsWith(today)).reduce((s, c) => s + c.cost_usd, 0);
  const myTotal = mine.reduce((s, c) => s + c.cost_usd, 0);
  const canRetry = (j: JobWithHotel) => profile?.role === "admin" || j.hotel?.owner_id === uid;

  return (
    <div className="space-y-3">
      <section aria-label="Workers" className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {(workers.data ?? []).map((w) => <WorkerCard key={w.id} w={w} now={now} />)}
        {workers.data && workers.data.length === 0 && (
          <div className="rounded-lg border border-dashed border-slate-300 bg-white p-3 text-slate-500">No browser of yours has reported yet. Start processing to register this one.</div>
        )}
        <div className="rounded-lg border border-dashed border-slate-300 bg-white p-3" data-testid="cost-card">
          <div className="font-medium">My LLM cost</div>
          <p className="mt-1 text-lg font-semibold tabular-nums" data-testid="cost-today">{usd(myToday)} <span className="text-xs font-normal text-slate-500">today</span></p>
          <p className="text-[11px] text-slate-500">{usd(myTotal)} total</p>
        </div>
      </section>

      <div className="flex flex-wrap items-center gap-1.5">
        <h1 className="mr-2 text-sm font-semibold">Jobs</h1>
        {(["mine", "all"] as const).map((s) => (
          <button key={s} type="button" data-testid={`jobs-scope-${s}`} aria-pressed={scope === s} onClick={() => setScope(s)}
            className={cn("cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium", scope === s ? "bg-slate-700 text-white" : "bg-white text-slate-600 ring-1 ring-slate-300 hover:bg-slate-100")}>
            {s === "mine" ? "My hotels" : "Everyone"}
          </button>
        ))}
        <span className="mx-1 h-4 w-px bg-slate-300" />
        {FILTERS.map((x) => (
          <button key={x.key} type="button" onClick={() => setFilter(x.key)} aria-pressed={filter === x.key} data-testid={`jobs-filter-${x.key}`}
            className={cn("cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium", filter === x.key ? "bg-slate-900 text-white" : "bg-white text-slate-600 ring-1 ring-slate-300 hover:bg-slate-100")}>
            {x.label}
          </button>
        ))}
        <span className="ml-auto text-[11px] text-slate-500">{(["running", "queued", "failed", "done"] as const).map((s) => `${s} ${counts[s] ?? 0}`).join(" · ")}</span>
      </div>

      {jobs.error && <ErrorText>{jobs.error.message}</ErrorText>}

      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full min-w-[720px] text-left text-xs">
          <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-2.5 py-1.5">Type</th>
              <th className="px-2.5 py-1.5">Status</th>
              <th className="px-2.5 py-1.5">Hotel</th>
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
                  {j.hotel_id ? <Link to={`/hotels/${j.hotel_id}`} className="text-blue-700 hover:underline">{j.hotel ? `${j.hotel.portal_id} ${j.hotel.name}` : "open"}</Link> : "-"}
                </td>
                <td className="px-2.5 py-1.5 text-right tabular-nums">{j.attempts}/{j.max_attempts}</td>
                <td className="px-2.5 py-1.5 text-slate-500">{ago(j.updated_at, now)}</td>
                <td className="max-w-[420px] px-2.5 py-1.5 text-rose-700">{j.error ? <span className="line-clamp-3 break-words">{j.error}</span> : ""}</td>
                <td className="px-2.5 py-1.5 text-right">
                  {j.status === "failed" && canRetry(j) && (
                    <Button size="sm" variant="outline" data-testid="job-retry" disabled={retrying === j.id} onClick={() => void retry(j)}>Retry</Button>
                  )}
                </td>
              </tr>
            ))}
            {!jobs.loading && list.length === 0 && <tr><td colSpan={7} className="px-2.5 py-6 text-center text-slate-500">No jobs in this view.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

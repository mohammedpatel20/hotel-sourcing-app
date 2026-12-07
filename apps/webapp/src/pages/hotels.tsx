import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { HotelStatus } from "@hsa/shared/schemas";
import { TOTAL_QUOTA } from "@hsa/shared/rules";
import { useAuth } from "../lib/auth";
import { listHotels, listProfiles } from "../lib/data";
import { igHandle, usd } from "../lib/format";
import { useResource } from "../lib/use-resource";
import { ImportDialog } from "../components/import-dialog";
import { StatusBadge, VerdictBadge } from "../components/badges";
import { Badge, cn, ErrorText, Input, Select } from "../components/ui";

export function HotelsPage() {
  const { session } = useAuth();
  const uid = session!.user.id;
  const navigate = useNavigate();
  const [scope, setScope] = useState<"mine" | "all">("mine");
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const { data, error, loading, reload } = useResource(
    () => listHotels({ scope, userId: uid, q, status: status || undefined }),
    [scope, q, status, uid],
    ["hotels", "clips", "jobs"],
  );
  const profiles = useResource(listProfiles, []);
  const ownerName = useMemo(() => new Map((profiles.data ?? []).map((p) => [p.user_id, p.display_name ?? p.user_id.slice(0, 8)])), [profiles.data]);
  const rows = data ?? [];
  const totalCost = rows.reduce((s, h) => s + h.cost_usd, 0);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-2 text-sm font-semibold">Hotels</h1>
        <div className="flex rounded-md ring-1 ring-slate-300" role="group" aria-label="Scope">
          {(["mine", "all"] as const).map((s) => (
            <button
              key={s}
              type="button"
              data-testid={`scope-${s}`}
              aria-pressed={scope === s}
              onClick={() => setScope(s)}
              className={cn("cursor-pointer px-2.5 py-1 text-xs font-medium first:rounded-l-md last:rounded-r-md", scope === s ? "bg-slate-900 text-white" : "bg-white text-slate-600 hover:bg-slate-100")}
            >
              {s === "mine" ? "Mine" : "All"}
            </button>
          ))}
        </div>
        <Input aria-label="Search" placeholder="Search name or ID" className="w-48" value={q} onChange={(e) => setQ(e.target.value)} />
        <Select aria-label="Status filter" className="w-36" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All statuses</option>
          {HotelStatus.options.map((s) => <option key={s} value={s}>{s.replaceAll("_", " ")}</option>)}
        </Select>
        <span className="text-[11px] text-slate-500" data-testid="hotels-total-cost">{rows.length} hotels · LLM {usd(totalCost)}</span>
        <div className="ml-auto"><ImportDialog onDone={() => void reload()} /></div>
      </div>

      {error && <ErrorText>Failed to load hotels: {error.message}</ErrorText>}

      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full min-w-[820px] text-left text-xs">
          <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-2.5 py-1.5">ID</th>
              <th className="px-2.5 py-1.5">Name</th>
              <th className="px-2.5 py-1.5">IG</th>
              <th className="px-2.5 py-1.5">Owner</th>
              <th className="px-2.5 py-1.5">Verdict</th>
              <th className="px-2.5 py-1.5 text-right">Pending</th>
              <th className="px-2.5 py-1.5 text-right">Approved</th>
              <th className="px-2.5 py-1.5">Status</th>
              <th className="px-2.5 py-1.5 text-right">LLM cost</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((h) => (
              <tr
                key={h.id}
                data-testid="hotel-row"
                tabIndex={0}
                onClick={() => navigate(`/hotels/${h.id}`)}
                onKeyDown={(e) => e.key === "Enter" && navigate(`/hotels/${h.id}`)}
                className="cursor-pointer border-b border-slate-100 last:border-0 hover:bg-slate-50"
              >
                <td className="px-2.5 py-1.5 font-mono">{h.portal_id}</td>
                <td className="px-2.5 py-1.5">
                  <Link to={`/hotels/${h.id}`} className="font-medium hover:underline" onClick={(e) => e.stopPropagation()}>{h.name}</Link>
                  <span className="ml-1.5 text-slate-400">{[h.city, h.country].filter(Boolean).join(", ")}</span>
                  {h.failed_jobs > 0 && <Badge tone="red" className="ml-1.5">{h.failed_jobs} failed</Badge>}
                  {h.active_jobs > 0 && <Badge tone="blue" className="ml-1.5">{h.active_jobs} active</Badge>}
                </td>
                <td className="px-2.5 py-1.5">
                  {h.ig_handle ? (
                    <a href={`https://www.instagram.com/${igHandle(h.ig_handle)}/`} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} className="text-blue-700 hover:underline">
                      @{igHandle(h.ig_handle)}
                    </a>
                  ) : <span className="text-slate-400">-</span>}
                </td>
                <td className="px-2.5 py-1.5" data-testid="hotel-owner">
                  {h.owner_id === uid ? <Badge tone="blue">me</Badge> : h.owner_id ? ownerName.get(h.owner_id) ?? h.owner_id.slice(0, 8) : <span className="text-slate-400">-</span>}
                </td>
                <td className="px-2.5 py-1.5"><VerdictBadge verdict={h.verdict} /></td>
                <td className="px-2.5 py-1.5 text-right tabular-nums">{h.clips_pending}</td>
                <td className="px-2.5 py-1.5 text-right tabular-nums">{h.clips_approved}/{TOTAL_QUOTA}</td>
                <td className="px-2.5 py-1.5"><StatusBadge status={h.status} /></td>
                <td className="px-2.5 py-1.5 text-right tabular-nums" data-testid="hotel-cost">{usd(h.cost_usd)}</td>
              </tr>
            ))}
            {!loading && rows.length === 0 && (
              <tr><td colSpan={9} className="px-2.5 py-6 text-center text-slate-500" data-testid="hotels-empty">No hotels{scope === "mine" ? " assigned to you" : ""}. Import some to start.</td></tr>
            )}
            {loading && !data && <tr><td colSpan={9} className="px-2.5 py-6 text-center text-slate-400">Loading...</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

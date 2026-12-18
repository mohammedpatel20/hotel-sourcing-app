"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ExternalLink } from "lucide-react";
import { HotelStatus, Verdict } from "@hsa/shared/schemas";
import { TOTAL_QUOTA } from "@hsa/shared/rules";
import { api } from "@/lib/api-client";
import { useResource } from "@/lib/ui/use-resource";
import { Input, Select } from "@/components/ui/input";
import { ImportDialog } from "@/components/import-dialog";
import { StatusBadge, VerdictBadge } from "@/components/badges";
import { Badge } from "@/components/ui/badge";

export default function HotelsPage() {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [verdict, setVerdict] = useState("");
  const { data, error, loading, reload } = useResource(
    () => api.listHotels({ q: q.trim() || undefined, status: status || undefined, verdict: verdict || undefined }),
    [q, status, verdict],
    ["hotels", "clips", "jobs"],
  );

  const rows = useMemo(() => data?.hotels ?? [], [data]);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-2 text-sm font-semibold">Hotels</h1>
        <Input aria-label="Search" placeholder="Search name or ID" className="w-48" value={q} onChange={(e) => setQ(e.target.value)} />
        <Select aria-label="Status filter" className="w-36" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All statuses</option>
          {HotelStatus.options.map((s) => <option key={s} value={s}>{s.replace("_", " ")}</option>)}
        </Select>
        <Select aria-label="Verdict filter" className="w-36" value={verdict} onChange={(e) => setVerdict(e.target.value)}>
          <option value="">All verdicts</option>
          {Verdict.options.map((v) => <option key={v} value={v}>{v.replace("_", " ")}</option>)}
          <option value="none">no verdict</option>
        </Select>
        <div className="ml-auto"><ImportDialog onDone={() => void reload()} /></div>
      </div>

      {error && <p role="alert" className="text-xs text-rose-600">Failed to load hotels: {error.message}</p>}

      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full min-w-[720px] text-left text-xs">
          <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-2.5 py-1.5">ID</th>
              <th className="px-2.5 py-1.5">Name</th>
              <th className="px-2.5 py-1.5">IG</th>
              <th className="px-2.5 py-1.5">Verdict</th>
              <th className="px-2.5 py-1.5 text-right">Coverage</th>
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
                onClick={() => router.push(`/hotels/${h.id}`)}
                onKeyDown={(e) => e.key === "Enter" && router.push(`/hotels/${h.id}`)}
                className="cursor-pointer border-b border-slate-100 last:border-0 hover:bg-slate-50"
              >
                <td className="px-2.5 py-1.5 font-mono">{h.portal_id}</td>
                <td className="px-2.5 py-1.5">
                  <Link href={`/hotels/${h.id}`} className="font-medium hover:underline" onClick={(e) => e.stopPropagation()}>{h.name}</Link>
                  <span className="ml-1.5 text-slate-400">{[h.city, h.country].filter(Boolean).join(", ")}</span>
                  {h.counts.failedJobs > 0 && <Badge tone="red" className="ml-1.5">{h.counts.failedJobs} failed</Badge>}
                </td>
                <td className="px-2.5 py-1.5">
                  {h.ig_handle ? (
                    <a
                      href={`https://www.instagram.com/${h.ig_handle.replace(/^@/, "")}/`}
                      target="_blank"
                      rel="noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      className="inline-flex items-center gap-1 text-blue-700 hover:underline"
                    >
                      @{h.ig_handle.replace(/^@/, "")}<ExternalLink size={10} />
                    </a>
                  ) : <span className="text-slate-400">-</span>}
                </td>
                <td className="px-2.5 py-1.5"><VerdictBadge verdict={h.verdict} /></td>
                <td className="px-2.5 py-1.5 text-right tabular-nums">{h.coverage == null ? "-" : `${Math.round(h.coverage * 100)}%`}</td>
                <td className="px-2.5 py-1.5 text-right tabular-nums">{h.counts.clips.approved}/{TOTAL_QUOTA}</td>
                <td className="px-2.5 py-1.5"><StatusBadge status={h.status} /></td>
                <td className="px-2.5 py-1.5 text-right tabular-nums" data-testid="hotel-cost">{h.costUsd == null ? "-" : `$${h.costUsd.toFixed(2)}`}</td>
              </tr>
            ))}
            {!loading && rows.length === 0 && (
              <tr><td colSpan={8} className="px-2.5 py-6 text-center text-slate-500">No hotels match.</td></tr>
            )}
            {loading && !data && (
              <tr><td colSpan={8} className="px-2.5 py-6 text-center text-slate-400">Loading...</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

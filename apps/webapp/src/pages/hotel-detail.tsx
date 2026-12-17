import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import { QC_ACTION_TO_STATUS, type QcAction } from "@hsa/shared/schemas";
import { TOTAL_QUOTA } from "@hsa/shared/rules";
import { useAuth } from "../lib/auth";
import { getHotel, type HotelDetail } from "../lib/data";
import { exportHotel } from "../lib/pipeline";
import { igHandle, usd } from "../lib/format";
import { toggleCheck, useDrafts, useQcHotkeys, type Draft } from "../lib/qc";
import { useQcAct } from "../lib/use-qc-act";
import { useResource } from "../lib/use-resource";
import { createLogger } from "../lib/log";
import type { QcClip } from "../lib/types";
import { ClipCard } from "../components/clip-card";
import { StatusBadge, VerdictBadge } from "../components/badges";
import { useToast } from "../components/toast";
import { Badge, Button, ErrorText } from "../components/ui";

const log = createLogger("hotel-detail");

function mapClip(d: HotelDetail, id: string, fn: (c: QcClip) => QcClip): HotelDetail {
  return { ...d, categories: d.categories.map((g) => ({ ...g, clips: g.clips.map((c) => (c.id === id ? fn(c) : c)) })) };
}

export function HotelDetailPage() {
  const { id = "" } = useParams();
  const { session, profile } = useAuth();
  const uid = session!.user.id;
  const toast = useToast();
  const { data, setData, error, loading, reload } = useResource(() => getHotel(id), [id], ["clips", "hotels", "jobs"]);
  const { get, patch } = useDrafts();
  const [focusId, setFocusId] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const flat = useMemo(() => (data ? data.categories.flatMap((g) => g.clips) : []), [data]);
  const reelUrl = useMemo(() => new Map((data?.reels ?? []).map((r) => [r.id, r.ig_url])), [data]);

  useEffect(() => {
    if (!focusId && flat.length) setFocusId((flat.find((c) => c.qc_status === "pending") ?? flat[0])!.id);
  }, [flat, focusId]);
  const focused = flat.find((c) => c.id === focusId) ?? null;

  const isOwner = data?.hotel.owner_id === uid;
  const canQc = isOwner || profile?.role === "admin";

  const move = useCallback((dir: 1 | -1) => {
    if (!flat.length) return;
    const i = flat.findIndex((c) => c.id === focusId);
    setFocusId(flat[Math.min(flat.length - 1, Math.max(0, i + dir))]!.id);
  }, [flat, focusId]);

  const optimistic = useCallback((clip: QcClip, action: QcAction, d: Draft) => {
    const snapshot = clip;
    setData((cur) => cur && mapClip(cur, clip.id, (c) => ({ ...c, qc_status: QC_ACTION_TO_STATUS[action], rating: d.rating, checks: d.checks, remark: d.remark.trim() || null, reviewed_at: new Date().toISOString() })));
    const i = flat.findIndex((c) => c.id === clip.id);
    const next = flat.slice(i + 1).find((c) => c.qc_status === "pending") ?? flat.find((c) => c.qc_status === "pending" && c.id !== clip.id);
    if (next) setFocusId(next.id);
    return () => setData((cur) => cur && mapClip(cur, clip.id, () => snapshot));
  }, [flat, setData]);

  const act = useQcAct({ get, patch, toast, optimistic, onConflict: () => void reload() });

  useQcHotkeys({
    onAction: (a) => focused && canQc && void act(focused, a),
    onRating: (n) => focused && canQc && focused.qc_status === "pending" && patch(focused, { rating: get(focused).rating === n ? null : n }),
    onCheck: (c) => focused && canQc && focused.qc_status === "pending" && patch(focused, { checks: toggleCheck(get(focused).checks, c) }),
    onNext: () => move(1),
    onPrev: () => move(-1),
  });

  async function onExport() {
    setExporting(true);
    const started = performance.now();
    try {
      const jobId = await exportHotel(id);
      log.info({ hotelId: id, jobId, durationMs: Math.round(performance.now() - started) }, "export queued");
      toast.success("Export queued. It runs while processing is on; files land in export/ of your working folder.");
      void reload();
    } catch (e) {
      log.error({ hotelId: id, err: e }, "export failed");
      toast.error(e instanceof Error ? e.message : "Export failed");
    } finally {
      setExporting(false);
    }
  }

  if (error && !data) return <ErrorText>{error.message}</ErrorText>;
  if (loading && !data) return <p className="text-xs text-slate-400">Loading...</p>;
  if (!data) return <ErrorText>Hotel not found.</ErrorText>;

  const { hotel } = data;
  const approved = flat.filter((c) => c.qc_status === "approved").length;
  const pending = flat.filter((c) => c.qc_status === "pending").length;
  const failed = data.jobs.filter((j) => j.status === "failed").length;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2">
        <Link to="/" aria-label="Back to hotels" className="text-slate-500 hover:text-slate-900">&larr;</Link>
        <h1 className="text-sm font-semibold" data-testid="hotel-name">{hotel.name}</h1>
        <span className="font-mono text-slate-500">{hotel.portal_id}</span>
        <span className="text-slate-400">{[hotel.city, hotel.country].filter(Boolean).join(", ")}</span>
        <VerdictBadge verdict={hotel.verdict} />
        <StatusBadge status={hotel.status} />
        {hotel.ig_handle && (
          <a href={`https://www.instagram.com/${igHandle(hotel.ig_handle)}/`} target="_blank" rel="noreferrer" className="text-blue-700 hover:underline">@{igHandle(hotel.ig_handle)}</a>
        )}
        {failed > 0 && <Link to="/jobs"><Badge tone="red">{failed} failed jobs</Badge></Link>}
        {!isOwner && <Badge tone="amber" data-testid="not-owner">QC on owner's computer</Badge>}
        <span className="text-[11px] text-slate-500">LLM {usd(data.costUsd)}</span>
        <span className="ml-auto tabular-nums" data-testid="approved-count">Approved {approved}/{TOTAL_QUOTA}</span>
        {isOwner && (
          <Button size="sm" data-testid="export-hotel" disabled={exporting || approved === 0} onClick={() => (pending === 0 || window.confirm(`${pending} clip(s) still pending review. Export the ${approved} approved clip(s) now?`)) && void onExport()}>
            {exporting ? "Queueing..." : "Export"}
          </Button>
        )}
        <span className="hidden text-[11px] text-slate-400 lg:inline">A approve · E edit · R reject · 1-5 rate · H/I/M checks · J/K next/prev</span>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-6">
        {data.categories.map((g) => {
          const empty = Math.max(0, g.quota - g.clips.length);
          return (
            <section key={g.slug} aria-label={g.name} className="space-y-2" data-testid={`category-${g.slug}`}>
              <h2 className="flex items-center justify-between rounded bg-slate-200 px-2 py-1 text-[11px] font-semibold">
                <span className="truncate" title={g.name}>{g.name}</span>
                <span className="tabular-nums text-slate-600">{g.clips.filter((c) => c.qc_status === "approved").length}/{g.quota}</span>
              </h2>
              {g.clips.map((c) => (
                <ClipCard
                  key={c.id}
                  clip={c}
                  draft={get(c)}
                  igUrl={reelUrl.get(c.reel_id)}
                  local={isOwner}
                  canQc={canQc}
                  focused={c.id === focusId}
                  onFocus={() => setFocusId(c.id)}
                  onPatch={(p) => patch(c, p)}
                  onAction={(a) => void act(c, a)}
                />
              ))}
              {Array.from({ length: empty }, (_, i) => (
                <div key={i} className="flex aspect-[9/16] max-h-[200px] w-full items-center justify-center rounded-lg border border-dashed border-slate-300 text-[11px] text-slate-400">Empty slot</div>
              ))}
            </section>
          );
        })}
      </div>
    </div>
  );
}

import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import { QC_ACTION_TO_STATUS, type QcAction } from "@hsa/shared/schemas";
import { TOTAL_QUOTA } from "@hsa/shared/rules";
import { useAuth } from "../lib/auth";
import { getHotel, type HotelDetail } from "../lib/data";
import { exportHotel } from "../lib/pipeline";
import { useEngine, useNow } from "../lib/engine";
import { igHandle } from "../lib/format";
import { hotelProgress } from "../lib/progress";
import { toggleCheck, useDrafts, useQcHotkeys, type Draft } from "../lib/qc";
import { useQcAct } from "../lib/use-qc-act";
import { useResource } from "../lib/use-resource";
import { createLogger } from "../lib/log";
import type { QcClip } from "../lib/types";
import { ClipCard } from "../components/clip-card";
import { AccountForm, NextStep, ProgressLine, Steps } from "../components/hotel-progress";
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
  const engine = useEngine();
  const now = useNow();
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
      toast.success("Export started. Files are saved in the export folder inside your chosen folder.");
      await engine.start();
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

  const p = hotelProgress(
    { status: hotel.status, clips_pending: pending, clips_approved: approved, clips_total: flat.length },
    data.jobs.filter((x) => x.status !== "done"),
    { running: engine.running, folderReady: engine.folderReady, igLoggedOut: engine.igLoggedOut }, now,
  );
  const showClips = flat.length > 0;

  return (
    <div className="space-y-3">
      <div className="space-y-2 rounded-lg border border-slate-200 bg-white px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <Link to="/" aria-label="Back to hotels" className="text-slate-500 hover:text-slate-900">&larr; Hotels</Link>
          <h1 className="text-base font-semibold" data-testid="hotel-name">{hotel.name}</h1>
          <span className="text-xs text-slate-500">{[hotel.portal_id, hotel.city, hotel.country].filter(Boolean).join(" · ")}</span>
          {hotel.ig_handle && (
            <a href={`https://www.instagram.com/${igHandle(hotel.ig_handle)}/`} target="_blank" rel="noreferrer" className="text-xs text-blue-700 hover:underline">@{igHandle(hotel.ig_handle)}</a>
          )}
          {!isOwner && <Badge tone="amber" data-testid="not-owner">QC on owner's computer</Badge>}
          {showClips && <span className="ml-auto text-[13px] tabular-nums" data-testid="approved-count">Approved {approved}/{TOTAL_QUOTA}</span>}
          {isOwner && showClips && (
            <Button data-testid="export-hotel" variant={pending ? "outline" : "default"} disabled={exporting || approved === 0} onClick={() => (pending === 0 || window.confirm(`${pending} clip(s) still pending review. Export the ${approved} approved clip(s) now?`)) && void onExport()}>
              {exporting ? "Starting..." : "Export"}
            </Button>
          )}
        </div>
        <Steps p={p} />
        {isOwner && (
          <div className="flex flex-wrap items-center gap-3">
            <ProgressLine p={p} />
            {p.action !== "export" && <NextStep hotelId={hotel.id} handle={hotel.ig_handle} p={p} onDone={() => void reload()} />}
          </div>
        )}
        {p.error && (
          <details className="text-xs text-slate-500"><summary className="cursor-pointer">Technical details</summary><p className="mt-1 break-words font-mono text-[11px]">{p.error}</p></details>
        )}
        {isOwner && !showClips && p.action !== "account" && (
          <details className="text-xs text-slate-500">
            <summary className="cursor-pointer">{hotel.ig_handle ? "Wrong Instagram account?" : "Know the Instagram account? Give it here"}</summary>
            <div className="mt-2"><AccountForm hotelId={hotel.id} current={hotel.ig_handle} onDone={() => void reload()} /></div>
          </details>
        )}
        {showClips && <p className="hidden text-[11px] text-slate-400 lg:block">Keys: A approve · E edit · R reject · 1-5 rate · H/I/M checks · J/K next/previous</p>}
      </div>

      {showClips && <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-6">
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
                <div key={i} className="flex aspect-[9/16] max-h-[200px] w-full items-center justify-center rounded-lg border border-dashed border-slate-300 text-[11px] text-slate-400">{p.step <= 2 && p.tone !== "bad" ? "Video coming" : "No video"}</div>
              ))}
            </section>
          );
        })}
      </div>}
    </div>
  );
}

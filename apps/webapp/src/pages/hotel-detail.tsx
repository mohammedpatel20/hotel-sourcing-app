import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { RemoveHotel } from "../components/remove-hotel";
import { QC_ACTION_TO_STATUS, type QcAction } from "@hsa/shared/schemas";
import { TOTAL_QUOTA } from "@hsa/shared/rules";
import { useAuth } from "../lib/auth";
import { getHotel, type HotelDetail } from "../lib/data";
import { exportHotel } from "../lib/pipeline";
import { useEngine, useNow } from "../lib/engine";
import { igHandle, posterSrc } from "../lib/format";
import { hotelProgress } from "../lib/progress";
import { toggleCheck, useDrafts, useQcHotkeys, type Draft } from "../lib/qc";
import { useQcAct } from "../lib/use-qc-act";
import { useResource } from "../lib/use-resource";
import { createLogger } from "../lib/log";
import type { QcClip } from "../lib/types";
import { ClipCard } from "../components/clip-card";
import { AccountForm, NextStep, ProgressLine, Steps } from "../components/hotel-progress";
import { useToast } from "../components/toast";
import { Badge, Button, cn, ErrorText } from "../components/ui";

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
  const navigate = useNavigate();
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
          {hotel.ig_handle && hotel.ig_source && <AccountSource source={hotel.ig_source} />}
          {!isOwner && <Badge tone="amber" data-testid="not-owner">QC on owner's computer</Badge>}
          {showClips && <span className="ml-auto text-[13px] tabular-nums" data-testid="approved-count">Approved {approved}/{TOTAL_QUOTA}</span>}
          {isOwner && showClips && (
            <Button data-testid="export-hotel" variant={pending ? "outline" : "default"} disabled={exporting || approved === 0} onClick={() => (pending === 0 || window.confirm(`${pending} clip(s) still pending review. Export the ${approved} approved clip(s) now?`)) && void onExport()}>
              {exporting ? "Starting..." : "Export"}
            </Button>
          )}
          {isOwner && <RemoveHotel hotel={hotel} onRemoved={() => navigate("/")} className={showClips ? "" : "ml-auto"} />}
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
        {showClips && <p className="hidden text-[11px] text-slate-400 lg:block">Keyboard: A approve · E needs editing · R reject · 1-5 rating · H/I/M checks · J/K next/previous clip</p>}
      </div>

      {showClips && (
        <div className="grid items-start gap-3 lg:grid-cols-[340px_minmax(0,1fr)]">
          <nav aria-label="Clips" className="space-y-3 rounded-xl border border-slate-200 bg-white p-3 lg:sticky lg:top-14 lg:max-h-[calc(100vh-8rem)] lg:overflow-auto">
            {data.categories.map((g) => {
              const empty = Math.max(0, g.quota - g.clips.length);
              return (
                <section key={g.slug} aria-label={g.name} data-testid={`category-${g.slug}`}>
                  <h2 className="mb-1.5 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    <span className="truncate" title={g.name}>{g.name}</span>
                    <span className="tabular-nums">{g.clips.filter((c) => c.qc_status === "approved").length}/{g.quota}</span>
                  </h2>
                  <div className="grid grid-cols-3 gap-1.5">
                    {g.clips.map((c) => <ClipTile key={c.id} clip={c} selected={c.id === focusId} onSelect={() => setFocusId(c.id)} />)}
                    {Array.from({ length: empty }, (_, i) => (
                      <div key={i} className="flex aspect-[9/16] items-center justify-center rounded-md border border-dashed border-slate-300 px-1 text-center text-[10px] text-slate-400">
                        {p.step <= 2 && p.tone !== "bad" ? "Video coming" : "No video"}
                      </div>
                    ))}
                  </div>
                </section>
              );
            })}
          </nav>
          <div className="min-w-0">
            {focused ? (
              <ClipCard
                key={focused.id}
                clip={focused}
                draft={get(focused)}
                igUrl={reelUrl.get(focused.reel_id)}
                local={isOwner}
                canQc={canQc}
                focused
                large
                onFocus={() => {}}
                onPatch={(x) => patch(focused, x)}
                onAction={(a) => void act(focused, a)}
              />
            ) : (
              <p className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">Pick a clip on the left.</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Where the account came from, so it can be verified at a glance. */
function AccountSource({ source }: { source: string }) {
  const site = source.match(/^website (https?:\/\/\S+)/)?.[1];
  if (site) return <a href={site} target="_blank" rel="noreferrer" className="text-xs text-emerald-700 hover:underline" data-testid="account-source">✓ linked on {new URL(site).hostname.replace(/^www\./, "")} ↗</a>;
  const text: Record<string, string> = { you: "entered by you", import: "given with the hotel", search: "from Instagram search, please check", "website google results": "from Google results" };
  return <span className={cn("text-xs", source === "search" ? "text-amber-700" : "text-slate-500")} data-testid="account-source">{text[source] ?? source}</span>;
}

const TILE_STATUS: Record<string, { label: string; cls: string }> = {
  pending: { label: "To review", cls: "bg-amber-400 text-amber-950" },
  approved: { label: "Approved", cls: "bg-emerald-500 text-white" },
  needs_editing: { label: "Editing", cls: "bg-orange-400 text-orange-950" },
  rejected: { label: "Rejected", cls: "bg-rose-500 text-white" },
};

/** Small thumbnail of one slot in the left list. */
function ClipTile({ clip, selected, onSelect }: { clip: QcClip; selected: boolean; onSelect: () => void }) {
  const src = posterSrc(clip.poster_b64);
  const st = TILE_STATUS[clip.qc_status] ?? TILE_STATUS.pending!;
  const noVideo = clip.qc_status === "rejected" && !clip.local_name && !src;
  return (
    <button
      type="button"
      data-testid="clip-tile"
      data-clip-id={clip.id}
      data-status={clip.qc_status}
      aria-pressed={selected}
      title={`${clip.label}: ${st.label}${clip.version > 1 ? ` (v${clip.version})` : ""}`}
      onClick={onSelect}
      className={cn("relative aspect-[9/16] cursor-pointer overflow-hidden rounded-md bg-slate-800 text-left", selected ? "ring-2 ring-blue-600 ring-offset-1" : "hover:ring-2 hover:ring-slate-300")}
    >
      {src ? <img src={src} alt="" className="h-full w-full object-cover" /> : <span className="flex h-full items-center justify-center px-1 text-center text-[10px] text-slate-400">{noVideo ? "No video" : "No preview"}</span>}
      <span className="absolute left-1 top-1 rounded bg-black/60 px-1 text-[10px] font-medium text-white">{clip.label.replace(/^\S+ /, "#")}</span>
      <span className={cn("absolute inset-x-1 bottom-1 rounded px-1 text-center text-[10px] font-semibold", st.cls)}>{st.label}</span>
    </button>
  );
}

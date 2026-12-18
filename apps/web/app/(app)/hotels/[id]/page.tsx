"use client";
import { use, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { QC_ACTION_TO_STATUS, type ClipWithUrl, type HotelDetailResponse, type QcAction } from "@hsa/shared/schemas";
import { CATEGORIES, TOTAL_QUOTA } from "@hsa/shared/rules";
import { api, ApiClientError } from "@/lib/api-client";
import { useResource } from "@/lib/ui/use-resource";
import { ACTION_LABEL, useDrafts, useQcHotkeys } from "@/lib/ui/qc";
import { ClipCard } from "@/components/clip-card";
import { StatusBadge, VerdictBadge } from "@/components/badges";
import { Badge } from "@/components/ui/badge";

function mapClip(d: HotelDetailResponse, id: string, fn: (c: ClipWithUrl) => ClipWithUrl): HotelDetailResponse {
  return { ...d, categories: d.categories.map((g) => ({ ...g, clips: g.clips.map((c) => (c.id === id ? fn(c) : c)) })) };
}

export default function HotelPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, setData, error, loading, reload } = useResource(() => api.getHotel(id), [id], ["clips", "hotels", "jobs"]);
  const { get, patch } = useDrafts();
  const [focusId, setFocusId] = useState<string | null>(null);

  const flat = useMemo(() => (data ? data.categories.flatMap((g) => g.clips) : []), [data]);
  const reelUrl = useMemo(() => new Map((data?.reels ?? []).map((r) => [r.id, r.ig_url])), [data]);

  // initial focus: first pending clip
  useEffect(() => {
    if (!focusId && flat.length) setFocusId((flat.find((c) => c.qc_status === "pending") ?? flat[0])!.id);
  }, [flat, focusId]);

  const focused = flat.find((c) => c.id === focusId) ?? null;

  const move = useCallback(
    (dir: 1 | -1) => {
      if (!flat.length) return;
      const i = flat.findIndex((c) => c.id === focusId);
      setFocusId(flat[Math.min(flat.length - 1, Math.max(0, i + dir))]!.id);
    },
    [flat, focusId],
  );

  const act = useCallback(
    async (clip: ClipWithUrl, action: QcAction) => {
      if (clip.qc_status !== "pending") return;
      const d = get(clip);
      const remark = d.remark.trim();
      if (action !== "approve" && !remark) {
        patch(clip, { pending: action });
        toast.error(`Remark required to ${ACTION_LABEL[action].toLowerCase()}`);
        document.getElementById(`remark-${clip.id}`)?.focus();
        return;
      }
      patch(clip, { pending: null });
      const snapshot = clip;
      setData((cur) =>
        cur
          ? mapClip(cur, clip.id, (c) => ({
              ...c,
              qc_status: QC_ACTION_TO_STATUS[action],
              rating: d.rating,
              remark: remark || null,
              reviewed_at: new Date().toISOString(),
            }))
          : cur,
      );
      // advance focus to next pending clip
      const i = flat.findIndex((c) => c.id === clip.id);
      const next = flat.slice(i + 1).find((c) => c.qc_status === "pending") ?? flat.find((c) => c.qc_status === "pending" && c.id !== clip.id);
      if (next) setFocusId(next.id);
      try {
        const res = await api.qcAction({ clipId: clip.id, action, rating: d.rating ?? undefined, remark: remark || undefined });
        setData((cur) => (cur ? mapClip(cur, clip.id, (c) => ({ ...c, ...res.clip })) : cur));
        toast.success(`${ACTION_LABEL[action]}: ${clip.fileName}`);
      } catch (e) {
        setData((cur) => (cur ? mapClip(cur, clip.id, () => snapshot) : cur));
        if (e instanceof ApiClientError && e.code === "conflict") {
          toast.error("Clip was already reviewed or replaced; refreshed");
          void reload();
        } else toast.error(e instanceof ApiClientError ? e.message : "QC action failed");
      }
    },
    [flat, get, patch, reload, setData],
  );

  useQcHotkeys({
    onAction: (a) => focused && void act(focused, a),
    onRating: (n) => focused && focused.qc_status === "pending" && patch(focused, { rating: get(focused).rating === n ? null : n }),
    onNext: () => move(1),
    onPrev: () => move(-1),
  });

  if (error && !data) return <p role="alert" className="text-xs text-rose-600">{error.message}</p>;
  if (loading || !data) return <p className="text-xs text-slate-400">Loading...</p>;

  const { hotel } = data;
  const approved = flat.filter((c) => c.qc_status === "approved").length;
  const failed = data.jobs.filter((j) => j.status === "failed").length;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2">
        <Link href="/" aria-label="Back to hotels" className="text-slate-500 hover:text-slate-900"><ArrowLeft size={16} /></Link>
        <h1 className="text-sm font-semibold">{hotel.name}</h1>
        <span className="font-mono text-slate-500">{hotel.portal_id}</span>
        <span className="text-slate-400">{[hotel.city, hotel.country].filter(Boolean).join(", ")}</span>
        <VerdictBadge verdict={hotel.verdict} />
        <StatusBadge status={hotel.status} />
        {hotel.ig_handle && (
          <a href={`https://www.instagram.com/${hotel.ig_handle.replace(/^@/, "")}/`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-blue-700 hover:underline">
            @{hotel.ig_handle.replace(/^@/, "")}<ExternalLink size={10} />
          </a>
        )}
        {failed > 0 && <Link href="/jobs"><Badge tone="red">{failed} failed jobs</Badge></Link>}
        <span className="ml-auto tabular-nums" data-testid="approved-count">Approved {approved}/{TOTAL_QUOTA}</span>
        <span className="hidden text-[11px] text-slate-400 lg:inline">A approve · E edit · R reject · 1-5 rate · J/K next/prev</span>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-6">
        {CATEGORIES.map((def) => {
          const g = data.categories.find((x) => x.category === def.slug);
          const clips = g?.clips ?? [];
          const empty = Math.max(0, def.quota - clips.length);
          return (
            <section key={def.slug} aria-label={def.name} className="space-y-2">
              <h2 className="flex items-center justify-between rounded bg-slate-200 px-2 py-1 text-[11px] font-semibold">
                <span className="truncate" title={def.name}>{def.name}</span>
                <span className="tabular-nums text-slate-600">{clips.filter((c) => c.qc_status === "approved").length}/{def.quota}</span>
              </h2>
              {clips.map((c) => (
                <ClipCard
                  key={c.id}
                  clip={c}
                  draft={get(c)}
                  igUrl={reelUrl.get(c.reel_id)}
                  focused={c.id === focusId}
                  onFocus={() => setFocusId(c.id)}
                  onPatch={(p) => patch(c, p)}
                  onAction={(a) => void act(c, a)}
                />
              ))}
              {Array.from({ length: empty }, (_, i) => (
                <div key={i} className="flex aspect-[9/16] max-h-[200px] w-full items-center justify-center rounded-lg border border-dashed border-slate-300 text-[11px] text-slate-400">
                  Empty slot
                </div>
              ))}
            </section>
          );
        })}
      </div>
    </div>
  );
}

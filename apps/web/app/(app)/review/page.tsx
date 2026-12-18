"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { type QcAction, type ReviewQueueItem } from "@hsa/shared/schemas";
import { categoryBySlug } from "@hsa/shared/rules";
import { api, ApiClientError } from "@/lib/api-client";
import { useResource } from "@/lib/ui/use-resource";
import { ACTION_LABEL, useDrafts, useQcHotkeys } from "@/lib/ui/qc";
import { ClipCard } from "@/components/clip-card";
import { Badge } from "@/components/ui/badge";

export default function ReviewPage() {
  const { data, error, loading, reload } = useResource(() => api.reviewQueue({ limit: 50 }), [], ["clips"]);
  const { get, patch } = useDrafts();
  const [queue, setQueue] = useState<ReviewQueueItem[]>([]);
  const [done, setDone] = useState(0);
  const handled = useRef(new Set<string>()); // acted on this session; hidden even if a refetch still lists them

  useEffect(() => {
    if (data) setQueue(data.clips.filter((c) => !handled.current.has(c.id)));
  }, [data]);

  const current = queue[0] ?? null;

  const act = useCallback(
    async (clip: ReviewQueueItem, action: QcAction) => {
      const d = get(clip);
      const remark = d.remark.trim();
      if (action !== "approve" && !remark) {
        patch(clip, { pending: action });
        toast.error(`Remark required to ${ACTION_LABEL[action].toLowerCase()}`);
        document.getElementById(`remark-${clip.id}`)?.focus();
        return;
      }
      patch(clip, { pending: null });
      handled.current.add(clip.id);
      setQueue((q) => q.filter((c) => c.id !== clip.id)); // auto-advance
      setDone((n) => n + 1);
      try {
        await api.qcAction({ clipId: clip.id, action, rating: d.rating ?? undefined, remark: remark || undefined });
        toast.success(`${ACTION_LABEL[action]}: ${clip.fileName}`);
      } catch (e) {
        handled.current.delete(clip.id);
        setQueue((q) => [{ ...clip, qc_status: "pending" }, ...q]); // rollback
        setDone((n) => n - 1);
        if (e instanceof ApiClientError && e.code === "conflict") {
          toast.error("Clip was already reviewed or replaced; refreshed");
          void reload();
        } else toast.error(e instanceof ApiClientError ? e.message : "QC action failed");
      }
    },
    [get, patch, reload],
  );

  const rotate = useCallback((dir: 1 | -1) => {
    setQueue((q) => (q.length < 2 ? q : dir === 1 ? [...q.slice(1), q[0]!] : [q[q.length - 1]!, ...q.slice(0, -1)]));
  }, []);

  useQcHotkeys({
    onAction: (a) => current && void act(current, a),
    onRating: (n) => current && patch(current, { rating: get(current).rating === n ? null : n }),
    onNext: () => rotate(1),
    onPrev: () => rotate(-1),
  });

  if (error && !data) return <p role="alert" className="text-xs text-rose-600">{error.message}</p>;
  if (loading && !data) return <p className="text-xs text-slate-400">Loading...</p>;

  const total = data?.total ?? 0;
  const remaining = Math.max(queue.length, total - done);

  return (
    <div className="mx-auto max-w-md space-y-2">
      <div className="flex items-center gap-2">
        <h1 className="text-sm font-semibold">Review queue</h1>
        <Badge tone="blue" data-testid="remaining">{remaining} pending</Badge>
        <span className="ml-auto hidden text-[11px] text-slate-400 sm:inline">A approve · E edit · R reject · 1-5 rate · J/K skip</span>
      </div>
      {current ? (
        <>
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <Link href={`/hotels/${current.hotel.id}`} className="font-medium hover:underline">{current.hotel.name}</Link>
            <span className="font-mono text-slate-500">{current.hotel.portal_id}</span>
            <Badge>{categoryBySlug(current.category).name}</Badge>
          </div>
          <ClipCard
            key={current.id}
            clip={current}
            draft={get(current)}
            igUrl={current.reel.ig_url}
            large
            focused
            autoPlay
            onPatch={(p) => patch(current, p)}
            onAction={(a) => void act(current, a)}
          />
        </>
      ) : (
        <div className="rounded-lg border border-dashed border-slate-300 bg-white p-8 text-center text-xs text-slate-500" data-testid="queue-empty">
          Queue empty. Nothing pending review.
        </div>
      )}
    </div>
  );
}

import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { categoryBySlug } from "@hsa/shared/rules";
import { useAuth } from "../lib/auth";
import { reviewQueue, type QueueItem } from "../lib/data";
import { toggleCheck, useDrafts, useQcHotkeys } from "../lib/qc";
import { useQcAct } from "../lib/use-qc-act";
import { useResource } from "../lib/use-resource";
import type { QcClip } from "../lib/types";
import { ClipCard } from "../components/clip-card";
import { useToast } from "../components/toast";
import { Badge, ErrorText } from "../components/ui";

export function ReviewPage() {
  const { session } = useAuth();
  const uid = session!.user.id;
  const toast = useToast();
  const { data, error, loading, reload } = useResource(() => reviewQueue(uid, 50), [uid], ["clips"]);
  const { get, patch } = useDrafts();
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [done, setDone] = useState(0);
  const handled = useRef(new Set<string>());

  useEffect(() => {
    if (data) setQueue(data.items.filter((c) => !handled.current.has(c.id)));
  }, [data]);
  const current = queue[0] ?? null;

  const optimistic = useCallback((clip: QcClip) => {
    const item = clip as QueueItem;
    handled.current.add(clip.id);
    setQueue((q) => q.filter((c) => c.id !== clip.id));
    setDone((n) => n + 1);
    return () => {
      handled.current.delete(clip.id);
      setQueue((q) => [item, ...q]);
      setDone((n) => n - 1);
    };
  }, []);
  const act = useQcAct({ get, patch, toast, optimistic, onConflict: () => void reload() });

  const rotate = useCallback((dir: 1 | -1) => {
    setQueue((q) => (q.length < 2 ? q : dir === 1 ? [...q.slice(1), q[0]!] : [q[q.length - 1]!, ...q.slice(0, -1)]));
  }, []);

  useQcHotkeys({
    onAction: (a) => current && void act(current, a),
    onRating: (n) => current && patch(current, { rating: get(current).rating === n ? null : n }),
    onCheck: (c) => current && patch(current, { checks: toggleCheck(get(current).checks, c) }),
    onNext: () => rotate(1),
    onPrev: () => rotate(-1),
  });

  if (error && !data) return <ErrorText>{error.message}</ErrorText>;
  if (loading && !data) return <p className="text-xs text-slate-400">Loading...</p>;
  const remaining = Math.max(queue.length, (data?.total ?? 0) - done);

  return (
    <div className="mx-auto max-w-md space-y-2">
      <div className="flex items-center gap-2">
        <h1 className="text-sm font-semibold">Review queue</h1>
        <Badge tone="blue" data-testid="remaining">{remaining} pending</Badge>
        <span className="ml-auto hidden text-[11px] text-slate-400 sm:inline">A approve · E edit · R reject · 1-5 rate · H/I/M checks · J/K skip</span>
      </div>
      <p className="text-[11px] text-slate-500">Your hotels only: clips are played from this computer's working folder.</p>
      {current ? (
        <>
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <Link to={`/hotels/${current.hotel.id}`} className="font-medium hover:underline">{current.hotel.name}</Link>
            <span className="font-mono text-slate-500">{current.hotel.portal_id}</span>
            <Badge>{categoryBySlug(current.categorySlug).name}</Badge>
          </div>
          <ClipCard
            key={current.id}
            clip={current}
            draft={get(current)}
            igUrl={current.reel?.ig_url}
            local
            canQc
            large
            focused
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

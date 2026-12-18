"use client";
import { useEffect, useRef } from "react";
import { Check, ExternalLink, Pencil, X } from "lucide-react";
import type { ClipWithUrl, QcAction } from "@hsa/shared/schemas";
import { cn } from "@/lib/ui/cn";
import { ACTION_KEY, ACTION_LABEL, type Draft } from "@/lib/ui/qc";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { QcBadge } from "@/components/badges";

export interface ClipCardProps {
  clip: ClipWithUrl;
  draft: Draft;
  igUrl?: string | null;
  focused?: boolean;
  large?: boolean;
  autoPlay?: boolean;
  onFocus?: () => void;
  onPatch: (p: Partial<Draft>) => void;
  onAction: (a: QcAction) => void;
}

const actionIcon = { approve: Check, needs_editing: Pencil, reject: X } as const;
const actionVariant = { approve: "approve", needs_editing: "edit", reject: "reject" } as const;

export function ClipCard({ clip, draft, igUrl, focused, large, autoPlay, onFocus, onPatch, onAction }: ClipCardProps) {
  const ref = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const reviewed = clip.qc_status !== "pending";
  const needRemark = draft.pending !== null && draft.remark.trim() === "";

  useEffect(() => {
    if (focused && !large) ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [focused, large]);

  // play the focused clip only, pause the rest
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    if (focused || autoPlay) void v.play().catch(() => {});
    else v.pause();
  }, [focused, autoPlay, clip.url]);

  return (
    <div
      ref={ref}
      data-testid="clip-card"
      data-clip-id={clip.id}
      data-focused={focused ? "true" : "false"}
      data-status={clip.qc_status}
      onClick={onFocus}
      className={cn(
        "rounded-lg border bg-white p-2 shadow-sm",
        focused ? "border-blue-500 ring-2 ring-blue-200" : "border-slate-200",
        large && "p-3",
      )}
    >
      <div className="mb-1.5 flex items-center gap-1.5 text-[11px]">
        <span className="font-medium">{clip.fileName.replace(/\.mp4$/, "")}</span>
        <Badge tone="gray">v{clip.version}</Badge>
        <span className="ml-auto flex items-center gap-1.5">
          <QcBadge status={clip.qc_status} />
          {igUrl && (
            <a href={igUrl} target="_blank" rel="noreferrer" className="text-slate-500 hover:text-blue-600" aria-label="Open reel on Instagram" onClick={(e) => e.stopPropagation()}>
              <ExternalLink size={12} />
            </a>
          )}
        </span>
      </div>

      <div className={cn("mx-auto aspect-[9/16] overflow-hidden rounded bg-black", large ? "max-h-[64vh]" : "max-h-[340px]")}>
        {clip.url ? (
          <video
            ref={video}
            src={clip.url}
            className="h-full w-full object-contain"
            muted
            loop
            playsInline
            controls
            preload="metadata"
          />
        ) : (
          <div className="flex h-full items-center justify-center text-xs text-slate-400">No file yet</div>
        )}
      </div>

      {clip.issues.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {clip.issues.map((i) => (
            <Badge key={i} tone="amber">{i}</Badge>
          ))}
        </div>
      )}

      <div className="mt-2 flex items-center gap-0.5" role="group" aria-label="Rating">
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            disabled={reviewed}
            aria-label={`Rate ${n}`}
            aria-pressed={draft.rating === n}
            onClick={(e) => {
              e.stopPropagation();
              onPatch({ rating: draft.rating === n ? null : n });
            }}
            className={cn(
              "h-6 flex-1 rounded border text-[11px] font-medium cursor-pointer disabled:cursor-default",
              draft.rating === n ? "border-slate-900 bg-slate-900 text-white" : "border-slate-300 bg-white hover:bg-slate-100",
            )}
          >
            {n}
          </button>
        ))}
      </div>

      <Textarea
        id={`remark-${clip.id}`}
        rows={large ? 3 : 2}
        disabled={reviewed}
        placeholder={draft.pending ? "Remark required..." : "Remark (required for edit / reject)"}
        value={draft.remark}
        aria-invalid={needRemark}
        className={cn("mt-1.5", needRemark && "border-rose-500")}
        onFocus={onFocus}
        onChange={(e) => onPatch({ remark: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === "Escape") (e.target as HTMLElement).blur();
          else if (e.key === "Enter" && !e.shiftKey && draft.pending && draft.remark.trim()) {
            e.preventDefault();
            onAction(draft.pending);
          }
        }}
      />
      {reviewed && clip.remark && <p className="mt-1 text-[11px] text-slate-500">Rated {clip.rating ?? "-"}/5</p>}

      <div className="mt-1.5 grid grid-cols-3 gap-1">
        {(["approve", "needs_editing", "reject"] as const).map((a) => {
          const Icon = actionIcon[a];
          return (
            <Button
              key={a}
              variant={actionVariant[a]}
              size="sm"
              disabled={reviewed}
              title={`${ACTION_LABEL[a]} (${ACTION_KEY[a]})`}
              aria-label={ACTION_LABEL[a]}
              onClick={(e) => {
                e.stopPropagation();
                onAction(a);
              }}
              className="px-1"
            >
              <Icon size={12} />
              <span className="text-[11px]">{large ? ACTION_LABEL[a] : ACTION_KEY[a]}</span>
            </Button>
          );
        })}
      </div>
    </div>
  );
}

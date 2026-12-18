// QC clip card (ported from MVP components/clip-card.tsx). Owner: plays the local clip via the extension (clip.read).
// Non-owner: poster image (clips.poster_b64) + "QC on owner's computer".
// Owner without the file on this computer (local_name null, e.g. hotel reassigned): poster + "Preparing on this
// computer" until the pipeline re-creates it (pipeline/materialize.ts). A file that turns out missing (clip.read
// NOT_DOWNLOADED) clears local_name so the pipeline picks it up the same way.
import { useEffect, useRef, type ReactNode } from "react";
import type { QcAction } from "@hsa/shared/schemas";
import { HARD_REJECTS, RATING_SCALE, SUBMIT_CHECKS, TARGET_RATING } from "@hsa/shared/rules";
import { ACTION_KEY, ACTION_LABEL, CHECK_KEY, missingChecks, toggleCheck, type Draft } from "../lib/qc";
import { useClipUrl } from "../lib/clip-url";
import { createLogger } from "../lib/log";
import { supabase } from "../lib/supabase";
import { posterSrc } from "../lib/format";
import type { QcClip } from "../lib/types";
import { QcBadge } from "./badges";
import { Badge, Button, cn, Select, Textarea } from "./ui";

export interface ClipCardProps {
  clip: QcClip;
  draft: Draft;
  igUrl?: string | null;
  /** caller owns the hotel: the clip file is on this computer */
  local: boolean;
  /** caller may QC (owner or admin) */
  canQc: boolean;
  focused?: boolean;
  large?: boolean;
  onFocus?: () => void;
  onPatch: (p: Partial<Draft>) => void;
  onAction: (a: QcAction) => void;
}

const log = createLogger("clip-card");
const PREPARING = "Preparing on this computer (keep processing on)";

/** Owner's clip file is gone from this computer: clear local_name so the pipeline re-creates it (owner RLS). */
async function markNotLocal(clip: QcClip): Promise<void> {
  const { error } = await supabase.from("clips").update({ local_name: null }).eq("id", clip.id).eq("local_name", clip.local_name!);
  if (error) log.warn({ clipId: clip.id, hotelId: clip.hotel_id, err: error }, "could not mark clip file missing");
  else log.info({ clipId: clip.id, hotelId: clip.hotel_id }, "clip file not on this computer; pipeline will re-create it");
}

const QC_WORD: Record<string, string> = { approved: "Approved", needs_editing: "Sent back for editing", rejected: "Rejected", pending: "Waiting for review" };
const actionVariant = { approve: "approve", needs_editing: "edit", reject: "reject" } as const;

function Poster({ b64, note, children }: { b64: string | null; note?: string; children?: ReactNode }) {
  const src = posterSrc(b64);
  return (
    <div className="relative h-full w-full">
      {src ? (
        <img src={src} alt="Clip poster" className="h-full w-full object-contain" data-testid="clip-poster" />
      ) : (
        <div className="flex h-full items-center justify-center px-3 text-center text-xs text-slate-400">No preview</div>
      )}
      {(note || children) && (
        <div className="absolute inset-x-0 bottom-0 bg-black/60 px-2 py-1 text-center text-[11px] text-white">
          {note}
          {children}
        </div>
      )}
    </div>
  );
}

export function ClipCard({ clip, draft, igUrl, local, canQc, focused, large, onFocus, onPatch, onAction }: ClipCardProps) {
  const ref = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const reviewed = clip.qc_status !== "pending";
  // owner without the file: the server refuses QC until the pipeline re-created it here
  const preparing = local && !clip.local_name && (clip.qc_status === "pending" || clip.qc_status === "approved");
  const disabled = reviewed || !canQc || preparing;
  const lowRating = draft.rating !== null && draft.rating < TARGET_RATING;
  const needRemark = draft.pending !== null && draft.remark.trim() === "" && (draft.pending !== "approve" || lowRating);
  const needChecks = draft.pending === "approve" && missingChecks(draft.checks).length > 0;
  const { url, error, errorCode, loading } = useClipUrl(clip.hotel_id, clip.local_name, local && Boolean(focused), clip.id);
  const missing = local && errorCode === "NOT_DOWNLOADED";
  useEffect(() => {
    if (missing) void markNotLocal(clip);
  }, [missing, clip.id]);

  useEffect(() => {
    if (focused && !large) ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [focused, large]);

  useEffect(() => {
    const v = video.current;
    if (!v) return;
    if (focused) void v.play().catch(() => {});
    else v.pause();
  }, [focused, url]);

  let media;
  if (!local) media = <Poster b64={clip.poster_b64} note="QC on owner's computer" />;
  else if (!clip.local_name || missing)
    media = (
      <Poster b64={clip.poster_b64} note={preparing || missing ? PREPARING : undefined}>
        {(preparing || missing) && <span data-testid="clip-preparing" />}
      </Poster>
    );
  else if (url) media = <video ref={video} src={url} className="h-full w-full object-contain" muted loop playsInline controls preload="metadata" data-testid="clip-video" />;
  else if (error) media = <Poster b64={clip.poster_b64} note={error} />;
  else media = <Poster b64={clip.poster_b64} note={loading ? "Loading clip..." : "Select to play"} />;

  const checks = (
    <div className={cn("space-y-1 rounded-md border px-2.5 py-2", needChecks ? "border-rose-500 bg-rose-50" : "border-slate-200")} role="group" aria-label="Submission checks">
      <p className="text-[11px] font-medium text-slate-500">Before approving, confirm</p>
      {SUBMIT_CHECKS.map((c) => (
        <label key={c.code} className="flex cursor-pointer items-center gap-2 text-xs" title={`${c.label} (${CHECK_KEY[c.code]})`}>
          <input
            type="checkbox"
            data-testid={`check-${c.code}`}
            disabled={disabled}
            checked={draft.checks.includes(c.code)}
            onChange={() => onPatch({ checks: toggleCheck(draft.checks, c.code) })}
          />
          {c.label}
          <kbd className="ml-auto text-[10px] text-slate-400">{CHECK_KEY[c.code]}</kbd>
        </label>
      ))}
    </div>
  );

  const controls = reviewed ? (
    <div className="space-y-1 rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-600" data-testid="qc-summary">
      <p><span className="font-medium text-slate-800">{QC_WORD[clip.qc_status]}</span>{clip.rating ? ` · rated ${clip.rating}/5` : ""}</p>
      {clip.remark && <p className="break-words">{clip.remark.replace(/^auto: /, "Automatic: ").replaceAll("_", " ")}</p>}
    </div>
  ) : (
    <div className="space-y-2.5">
      <div>
        <p className="mb-1 text-[11px] font-medium text-slate-500">Rating</p>
        <div className="flex gap-1" role="group" aria-label="Rating">
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              type="button"
              disabled={disabled}
              aria-label={`Rate ${n}`}
              title={`${n}: ${RATING_SCALE[n]}`}
              aria-pressed={draft.rating === n}
              data-testid={`rate-${n}`}
              onClick={(e) => { e.stopPropagation(); onPatch({ rating: draft.rating === n ? null : n }); }}
              className={cn("h-8 flex-1 cursor-pointer rounded-md border text-xs font-medium disabled:cursor-default disabled:opacity-50", draft.rating === n ? "border-slate-900 bg-slate-900 text-white" : "border-slate-300 bg-white hover:bg-slate-100")}
            >
              {n}
            </button>
          ))}
        </div>
        {draft.rating !== null && <p className="mt-1 text-[11px] text-slate-500" data-testid="rating-meaning">{RATING_SCALE[draft.rating]}</p>}
      </div>
      {checks}
      <Textarea
        id={`remark-${clip.id}`}
        data-testid="qc-remark"
        rows={2}
        disabled={disabled}
        placeholder={needRemark ? "Write a short remark first" : "Remark (needed for Needs editing / Reject)"}
        value={draft.remark}
        aria-invalid={needRemark}
        className={cn(needRemark && "border-rose-500")}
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
      <Select aria-label="Reject reason" data-testid="reject-reason" disabled={disabled} value={draft.rejectCode} onClick={(e) => e.stopPropagation()} onChange={(e) => onPatch({ rejectCode: e.target.value })}>
        <option value="">Reject reason (optional)</option>
        {HARD_REJECTS.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
      </Select>
      <div className="grid grid-cols-3 gap-1.5">
        {(["approve", "needs_editing", "reject"] as const).map((a) => (
          <Button
            key={a}
            variant={actionVariant[a]}
            disabled={disabled}
            title={`${ACTION_LABEL[a]} (key ${ACTION_KEY[a]})`}
            aria-label={ACTION_LABEL[a]}
            data-testid={`qc-${a}`}
            onClick={(e) => { e.stopPropagation(); onAction(a); }}
            className="h-9 px-1"
          >
            {ACTION_LABEL[a]}
          </Button>
        ))}
      </div>
    </div>
  );

  return (
    <div
      ref={ref}
      data-testid="clip-card"
      data-clip-id={clip.id}
      data-focused={focused ? "true" : "false"}
      data-status={clip.qc_status}
      onClick={onFocus}
      className={cn("rounded-xl border bg-white p-3 shadow-sm", focused && !large ? "border-blue-500 ring-2 ring-blue-200" : "border-slate-200")}
    >
      <div className="mb-2 flex items-center gap-2 text-xs">
        <span className="text-sm font-semibold">{clip.label}</span>
        {clip.version > 1 && <Badge title="Version">v{clip.version}</Badge>}
        <QcBadge status={clip.qc_status} />
        {clip.issues.map((i) => <Badge key={i} tone="amber">{i.replaceAll("_", " ")}</Badge>)}
        {igUrl && (
          <a href={igUrl} target="_blank" rel="noreferrer" className="ml-auto text-blue-700 hover:underline" onClick={(e) => e.stopPropagation()}>
            Original on Instagram ↗
          </a>
        )}
      </div>
      <div className={cn(large && "grid gap-4 md:grid-cols-[minmax(0,1fr)_300px]")}>
        <div className={cn("mx-auto aspect-[9/16] w-full overflow-hidden rounded-lg bg-slate-900", large ? "max-h-[70vh] max-w-[400px]" : "max-h-[340px]")}>{media}</div>
        <div className={cn(!large && "mt-2")}>{controls}</div>
      </div>
    </div>
  );
}

// Shared QC action flow (hotel detail + review queue): validate remark, optimistic update, RPC, rollback on error.
import { useCallback } from "react";
import { HARD_REJECTS, TARGET_RATING } from "@hsa/shared/rules";
import type { QcAction } from "@hsa/shared/schemas";
import { applyQcAction, ConflictError } from "./data";
import { ACTION_LABEL, missingChecks, type Draft } from "./qc";
import type { QcClip } from "./types";

interface Toasts { success(t: string): void; error(t: string): void }

export function useQcAct(o: {
  get: (c: QcClip) => Draft;
  patch: (c: QcClip, p: Partial<Draft>) => void;
  toast: Toasts;
  /** optimistic apply; return a rollback fn */
  optimistic: (clip: QcClip, action: QcAction, d: Draft) => () => void;
  onConflict: () => void;
}) {
  const { get, patch, toast, optimistic, onConflict } = o;
  return useCallback(
    async (clip: QcClip, action: QcAction) => {
      if (clip.qc_status !== "pending") return;
      const d = get(clip);
      const remark = d.remark.trim();
      const reasonLabel = HARD_REJECTS.find((r) => r.code === d.rejectCode)?.label ?? "";
      const missing = action === "approve" ? missingChecks(d.checks) : [];
      if (missing.length) {
        patch(clip, { pending: action });
        toast.error(`Tick before approving: ${missing.map((c) => c.label).join(", ")}`);
        return;
      }
      const lowApprove = action === "approve" && d.rating !== null && d.rating < TARGET_RATING;
      const ok = (action === "approve" && !lowApprove) || remark || (action === "reject" && d.rejectCode);
      if (!ok) {
        patch(clip, { pending: action });
        toast.error(
          lowApprove
            ? `Rated ${d.rating}: reviewers aim for ${TARGET_RATING}+. Add a remark to approve anyway`
            : `Remark required to ${ACTION_LABEL[action].toLowerCase()}`,
        );
        document.getElementById(`remark-${clip.id}`)?.focus();
        return;
      }
      patch(clip, { pending: null });
      const rollback = optimistic(clip, action, d);
      try {
        await applyQcAction({
          clipId: clip.id,
          action,
          rating: d.rating,
          remark: remark || (action === "reject" ? reasonLabel : "") || null,
          checks: d.checks,
          rejectCode: action === "reject" && d.rejectCode ? d.rejectCode : null,
        });
        toast.success(`${ACTION_LABEL[action]}: ${clip.label}`);
      } catch (e) {
        rollback();
        if (e instanceof ConflictError) {
          toast.error("Clip was already reviewed or replaced; refreshed");
          onConflict();
        } else toast.error(e instanceof Error ? e.message : "QC action failed");
      }
    },
    [get, patch, toast, optimistic, onConflict],
  );
}

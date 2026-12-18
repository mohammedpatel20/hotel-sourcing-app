"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ClipRow, QcAction } from "@hsa/shared/schemas";

export interface Draft {
  rating: number | null;
  remark: string;
  /** action waiting for a remark (E / R pressed with empty remark) */
  pending: QcAction | null;
}

export const ACTION_LABEL: Record<QcAction, string> = { approve: "Approve", needs_editing: "Needs editing", reject: "Reject" };
export const ACTION_KEY: Record<QcAction, string> = { approve: "A", needs_editing: "E", reject: "R" };

/** Per-clip draft state (rating, remark), seeded from the clip row. */
export function useDrafts() {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const ref = useRef(drafts);
  ref.current = drafts;
  const get = useCallback(
    (c: Pick<ClipRow, "id" | "rating" | "remark">): Draft =>
      ref.current[c.id] ?? { rating: c.rating, remark: c.remark ?? "", pending: null },
    [],
  );
  const patch = useCallback((c: Pick<ClipRow, "id" | "rating" | "remark">, p: Partial<Draft>) => {
    setDrafts((d) => ({ ...d, [c.id]: { ...(d[c.id] ?? { rating: c.rating, remark: c.remark ?? "", pending: null }), ...p } }));
  }, []);
  return { drafts, get, patch };
}

const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);

/** Global QC shortcuts: A / E / R, 1-5, J / K. Ignored while typing in a field. */
export function useQcHotkeys(h: {
  onAction: (a: QcAction) => void;
  onRating: (n: number) => void;
  onNext: () => void;
  onPrev: () => void;
}) {
  const ref = useRef(h);
  ref.current = h;
  useEffect(() => {
    const fn = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      const k = e.key.toLowerCase();
      if (k === "a") ref.current.onAction("approve");
      else if (k === "e") ref.current.onAction("needs_editing");
      else if (k === "r") ref.current.onAction("reject");
      else if (k >= "1" && k <= "5") ref.current.onRating(Number(k));
      else if (k === "j") ref.current.onNext();
      else if (k === "k") ref.current.onPrev();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", fn);
    return () => window.removeEventListener("keydown", fn);
  }, []);
}

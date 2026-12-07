import type { HotelStatus, JobStatus, QcStatus, Verdict } from "@hsa/shared/schemas";
import { Badge } from "./ui";

export function VerdictBadge({ verdict }: { verdict: Verdict | null }) {
  if (!verdict) return <Badge>pending</Badge>;
  const tone = verdict === "go" ? "green" : verdict === "skip" ? "amber" : "red";
  return <Badge tone={tone}>{verdict.replaceAll("_", " ")}</Badge>;
}

export function StatusBadge({ status }: { status: HotelStatus }) {
  const tone =
    status === "exported" ? "green"
    : status === "reviewing" || status === "exporting" ? "blue"
    : status === "skipped" || status === "not_found" || status === "no_usable_clips" ? "red"
    : "gray";
  return <Badge tone={tone} data-testid="hotel-status">{status.replaceAll("_", " ")}</Badge>;
}

export function QcBadge({ status }: { status: QcStatus }) {
  const tone = status === "approved" ? "green" : status === "needs_editing" ? "amber" : status === "rejected" ? "red" : "gray";
  return <Badge tone={tone} data-testid="qc-status">{status.replaceAll("_", " ")}</Badge>;
}

export const jobTone = { queued: "gray", running: "blue", done: "green", failed: "red" } as const satisfies Record<JobStatus, string>;

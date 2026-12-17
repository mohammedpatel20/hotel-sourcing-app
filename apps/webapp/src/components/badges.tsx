import type { JobStatus, QcStatus } from "@hsa/shared/schemas";
import { Badge } from "./ui";

export function QcBadge({ status }: { status: QcStatus }) {
  const tone = status === "approved" ? "green" : status === "needs_editing" ? "amber" : status === "rejected" ? "red" : "gray";
  return <Badge tone={tone} data-testid="qc-status">{status.replaceAll("_", " ")}</Badge>;
}

export const jobTone = { queued: "gray", running: "blue", done: "green", failed: "red" } as const satisfies Record<JobStatus, string>;

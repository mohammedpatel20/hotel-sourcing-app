import { QcActionInput, QcActionResponse } from "@hsa/shared/schemas";
import { applyQcAction } from "@/lib/db/clips";
import { HttpError, ok, route } from "@/lib/server/http";

export const dynamic = "force-dynamic";

export const POST = route(async ({ req, db, log }) => {
  const json = await req.json().catch(() => {
    throw new HttpError("bad_request", "Body must be JSON");
  });
  const input = QcActionInput.parse(json);
  const res = await applyQcAction(db, input);
  log.info({ clipId: input.clipId, hotelId: res.clip.hotel_id, action: input.action, enqueuedJobId: res.enqueuedJobId }, "qc action");
  return ok(res, QcActionResponse);
});

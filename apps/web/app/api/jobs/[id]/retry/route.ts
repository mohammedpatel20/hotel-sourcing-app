import { JobRetryResponse, Uuid } from "@hsa/shared/schemas";
import { retryJob } from "@/lib/db/jobs";
import { ok, route } from "@/lib/server/http";

export const dynamic = "force-dynamic";

export const POST = route<{ id: string }>(async ({ db, params, log }) => {
  const id = Uuid.parse(params.id);
  const job = await retryJob(db, id);
  log.info({ jobId: id, jobType: job.type, hotelId: job.hotel_id }, "job retried");
  return ok({ job }, JobRetryResponse);
});

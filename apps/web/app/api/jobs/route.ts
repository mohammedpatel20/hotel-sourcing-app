import { JobsListQuery, JobsListResponse } from "@hsa/shared/schemas";
import { listJobs } from "@/lib/db/jobs";
import { ok, route } from "@/lib/server/http";

export const dynamic = "force-dynamic";

export const GET = route(async ({ req, db }) => {
  const q = JobsListQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
  return ok(await listJobs(db, q), JobsListResponse);
});

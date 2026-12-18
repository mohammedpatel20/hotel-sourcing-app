import { ReviewQueueQuery, ReviewQueueResponse } from "@hsa/shared/schemas";
import { reviewQueue } from "@/lib/db/clips";
import { ok, route } from "@/lib/server/http";

export const dynamic = "force-dynamic";

export const GET = route(async ({ req, db }) => {
  const q = ReviewQueueQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
  return ok(await reviewQueue(db, q), ReviewQueueResponse);
});

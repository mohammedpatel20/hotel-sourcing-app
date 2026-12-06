import { SignedUrlResponse, Uuid } from "@hsa/shared/schemas";
import { clipSignedUrl } from "@/lib/db/clips";
import { ok, route } from "@/lib/server/http";

export const dynamic = "force-dynamic";

export const GET = route<{ id: string }>(async ({ db, params }) => {
  const id = Uuid.parse(params.id);
  return ok(await clipSignedUrl(db, id), SignedUrlResponse);
});

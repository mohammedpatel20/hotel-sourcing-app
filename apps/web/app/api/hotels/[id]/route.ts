import { Uuid } from "@hsa/shared/schemas";
import { HotelDetailResponse } from "@hsa/shared/schemas";
import { getHotelDetail } from "@/lib/db/hotels";
import { HttpError, ok, route } from "@/lib/server/http";

export const dynamic = "force-dynamic";

export const GET = route<{ id: string }>(async ({ db, params }) => {
  const id = Uuid.parse(params.id);
  const detail = await getHotelDetail(db, id);
  if (!detail) throw new HttpError("not_found", "Hotel not found");
  return ok(detail, HotelDetailResponse);
});

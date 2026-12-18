import { listHotels } from "@/lib/db/hotels";
import { HotelListResponseWithCost, HotelsQuery } from "@/lib/schemas";
import { ok, route } from "@/lib/server/http";

export const dynamic = "force-dynamic";

export const GET = route(async ({ req, db }) => {
  const q = HotelsQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
  return ok({ hotels: await listHotels(db, q) }, HotelListResponseWithCost);
});

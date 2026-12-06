import { listCosts } from "@/lib/db/costs";
import { CostsResponse } from "@/lib/schemas";
import { ok, route } from "@/lib/server/http";

export const dynamic = "force-dynamic";

export const GET = route(async ({ db }) => ok(await listCosts(db), CostsResponse));

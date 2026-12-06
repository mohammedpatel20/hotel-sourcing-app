import { RunnersResponse } from "@hsa/shared/schemas";
import { listRunners } from "@/lib/db/jobs";
import { ok, route } from "@/lib/server/http";

export const dynamic = "force-dynamic";

export const GET = route(async ({ db }) => ok({ runners: await listRunners(db) }, RunnersResponse));

import { fetchAll, type Db } from "@/lib/server/http";
import type { CostsResponse } from "@/lib/schemas";

export async function listCosts(db: Db): Promise<CostsResponse> {
  const rows = await fetchAll((a, b) => db.from("hotel_costs").select("*").range(a, b));
  const costs = rows.flatMap((r) =>
    r.hotel_id ? [{ hotelId: r.hotel_id, llmCalls: r.llm_calls ?? 0, costUsd: Number(r.cost_usd ?? 0) }] : [],
  );
  return { costs, totalUsd: costs.reduce((s, c) => s + c.costUsd, 0) };
}

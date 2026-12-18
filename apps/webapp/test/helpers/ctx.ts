import { createLogger } from "../../src/lib/log";
import type { Bridge } from "../../src/lib/bridge";
import type { JobCtx, ParsedJob } from "../../src/pipeline/types";
import { JobPayloadByType, type JobPayloadMap, type JobType } from "@hsa/shared/schemas";
import type { FakeSupabase } from "./fake-supabase";

export const WORKER = "11111111-1111-4111-8111-111111111111";

export function makeCtx(db: FakeSupabase, bridge: Bridge): JobCtx & { events: { kind: string; data: object }[] } {
  const events: { kind: string; data: object }[] = [];
  return {
    supabase: db as never,
    bridge,
    log: createLogger("test"),
    userId: "user-1",
    workerId: WORKER,
    ig: { pausedUntil: 0, reason: null },
    events,
    emit: async (kind, data = {}) => {
      events.push({ kind, data });
    },
  };
}

export function job<T extends JobType>(type: T, payload: unknown, id = "22222222-2222-4222-8222-222222222222"): ParsedJob<T> {
  return { id, type, payload: JobPayloadByType[type].parse(payload) as JobPayloadMap[T], hotelId: (payload as { hotelId?: string }).hotelId ?? null, attempts: 1, maxAttempts: 3 };
}

import { JobStatus, type JobRow, type JobsListQuery, type RunnerRow } from "@hsa/shared";
import type { z } from "zod";
import { check, HttpError, type Db } from "@/lib/server/http";

export async function listJobs(db: Db, query: z.infer<typeof JobsListQuery>) {
  let q = db.from("jobs").select("*").order("created_at", { ascending: false }).limit(query.limit);
  if (query.status) q = q.eq("status", query.status);
  if (query.type) q = q.eq("type", query.type);
  if (query.hotelId) q = q.eq("hotel_id", query.hotelId);
  const jobs = check(await q) as unknown as JobRow[];
  const counts = Object.fromEntries(JobStatus.options.map((s) => [s, 0])) as Record<JobStatus, number>;
  await Promise.all(
    JobStatus.options.map(async (s) => {
      let c = db.from("jobs").select("id", { count: "exact", head: true }).eq("status", s);
      if (query.hotelId) c = c.eq("hotel_id", query.hotelId);
      const { count, error } = await c;
      if (error) throw new Error(error.message);
      counts[s] = count ?? 0;
    }),
  );
  return { jobs, counts };
}

export async function retryJob(db: Db, id: string): Promise<JobRow> {
  const cur = check(await db.from("jobs").select("status").eq("id", id).maybeSingle());
  if (!cur) throw new HttpError("not_found", "Job not found");
  if (cur.status === "queued" || cur.status === "running") throw new HttpError("conflict", `Job is ${cur.status}`);
  const { data, error } = await db.rpc("retry_job", { p_id: id });
  if (error) {
    if (error.code === "P0002") throw new HttpError("conflict", "Job not retryable");
    throw new Error(error.message);
  }
  return data as unknown as JobRow;
}

export async function listRunners(db: Db): Promise<RunnerRow[]> {
  return check(await db.from("runners").select("*").order("id")) as unknown as RunnerRow[];
}

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { enqueueArgs, type HotelRow, type HotelStatus, type JobSpec } from "@hsa/shared/schemas";
import type { Json } from "@hsa/shared";
import { FatalError, RetryableError, type Db, type JobContext, type ParsedJob } from "@hsa/shared/jobs";
import type { LlmCtx } from "../agents/llm";

// Small DB/storage helpers shared by handlers. Supabase errors are retryable unless they are "not found".

type PgError = { message: string; code?: string } | null;

export function check<T>(res: { data: T; error: PgError }, what: string): T {
  if (res.error) throw new RetryableError(`${what}: ${res.error.message}`, { cause: res.error });
  return res.data;
}

export async function getHotel(db: Db, id: string): Promise<HotelRow> {
  const h = check(await db.from("hotels").select("*").eq("id", id).maybeSingle(), "load hotel");
  if (!h) throw new FatalError(`hotel ${id} not found`);
  return h as HotelRow;
}

export async function updateHotel(
  db: Db,
  ctx: JobContext,
  hotel: Pick<HotelRow, "id" | "status">,
  patch: Partial<Pick<HotelRow, "status" | "ig_handle" | "ig_account_type" | "coverage" | "verdict">>,
): Promise<void> {
  check(await db.from("hotels").update(patch).eq("id", hotel.id), "update hotel");
  if (patch.status && patch.status !== hotel.status) {
    ctx.log.info({ from: hotel.status, to: patch.status }, "hotel status");
    await ctx.emit("hotel_status", { hotelId: hotel.id, from: hotel.status, to: patch.status });
  }
}

/** Set status only when the hotel is in one of `from` (avoid moving a hotel backwards). */
export async function advanceStatus(db: Db, ctx: JobContext, hotel: HotelRow, to: HotelStatus, from: HotelStatus[]): Promise<void> {
  if (from.includes(hotel.status)) await updateHotel(db, ctx, hotel, { status: to });
}

export async function enqueue(db: Db, spec: JobSpec): Promise<string> {
  const { p_dedupe_key, ...args } = enqueueArgs(spec);
  const res = await db.rpc("enqueue_job", { ...args, p_payload: args.p_payload as Json, ...(p_dedupe_key ? { p_dedupe_key } : {}) });
  const row = check(res, `enqueue ${spec.type}`) as { id?: string } | null;
  return row?.id ?? "";
}

export async function download(db: Db, bucket: string, path: string, dest: string): Promise<string> {
  const { data, error } = await db.storage.from(bucket).download(path);
  if (error || !data) throw new RetryableError(`download ${bucket}/${path}: ${error?.message ?? "no data"}`, { cause: error });
  await writeFile(dest, Buffer.from(await data.arrayBuffer()));
  return dest;
}

export async function upload(db: Db, bucket: string, path: string, body: Buffer, contentType: string): Promise<void> {
  const { error } = await db.storage.from(bucket).upload(path, body, { contentType, upsert: true });
  if (error) throw new RetryableError(`upload ${bucket}/${path}: ${error.message}`, { cause: error });
}

export async function withTmp<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "hsa-job-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function llmCtx(job: ParsedJob, ctx: JobContext): LlmCtx {
  return { log: ctx.log, emit: ctx.emit, jobId: job.id };
}

/** Postgres unique violation (idempotent insert on retry). */
export const isUniqueViolation = (e: PgError) => e?.code === "23505";

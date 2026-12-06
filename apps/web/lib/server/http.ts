import { ZodError, type ZodType } from "zod";
import { NextResponse, type NextRequest } from "next/server";
import { createLogger, type ApiError, type Database, type Logger } from "@hsa/shared";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";

export type Db = SupabaseClient<Database>;
type Code = ApiError["error"]["code"];
const STATUS: Record<Code, number> = { bad_request: 400, unauthorized: 401, not_found: 404, conflict: 409, internal: 500 };

export class HttpError extends Error {
  constructor(readonly code: Code, message: string, readonly details?: unknown) {
    super(message);
  }
}

export const log = createLogger("web");

export function errorResponse(code: Code, message: string, details?: unknown) {
  const body: ApiError = { error: { code, message, ...(details === undefined ? {} : { details }) } };
  return NextResponse.json(body, { status: STATUS[code] });
}

/** Validate a response body against its schema outside production (docs/API.md). */
export function ok<T>(body: T, schema?: ZodType<T>, status = 200) {
  if (schema && process.env.NODE_ENV !== "production") schema.parse(body);
  return NextResponse.json(body, { status });
}

export interface RouteCtx<P> {
  req: NextRequest;
  db: Db;
  user: User;
  log: Logger;
  params: P;
}

/** Auth + error mapping + request logging for every route handler. */
export function route<P = Record<string, never>>(fn: (c: RouteCtx<P>) => Promise<Response>) {
  return async (req: NextRequest, extra?: { params: Promise<P> }): Promise<Response> => {
    const started = Date.now();
    const rlog = log.child({ method: req.method, path: req.nextUrl.pathname });
    try {
      const db = await createClient();
      const { data } = await db.auth.getUser();
      if (!data.user) return errorResponse("unauthorized", "Sign in required");
      const params = (extra?.params ? await extra.params : {}) as P;
      const res = await fn({ req, db, user: data.user, log: rlog, params });
      rlog.info({ status: res.status, durationMs: Date.now() - started }, "request");
      return res;
    } catch (e) {
      if (e instanceof ZodError) return errorResponse("bad_request", "Invalid request", e.issues);
      if (e instanceof HttpError) {
        rlog.warn({ status: STATUS[e.code], code: e.code, durationMs: Date.now() - started }, e.message);
        return errorResponse(e.code, e.message, e.details);
      }
      rlog.error({ err: e, durationMs: Date.now() - started }, "request failed");
      return errorResponse("internal", "Internal error");
    }
  };
}

/** PostgREST errors are plain objects, not Error instances. */
export function check<T>(res: { data: T; error: { message: string; code?: string } | null }): T {
  if (res.error) throw Object.assign(new Error(res.error.message), { code: res.error.code });
  return res.data;
}

/** Fetch every row of a query in 1000-row pages (PostgREST caps responses). */
export async function fetchAll<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await page(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) return out;
  }
}

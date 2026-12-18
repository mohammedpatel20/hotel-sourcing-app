import type { z } from "zod";
import {
  ApiError,
  HotelDetailResponse,
  ImportResponse,
  JobRetryResponse,
  JobsListResponse,
  QcActionResponse,
  ReviewQueueResponse,
  RunnersResponse,
  SignedUrlResponse,
  type ImportRequest,
  type JobStatus,
  type JobType,
  type QcActionInput,
} from "@hsa/shared/schemas";
import { CostsResponse, HotelListResponseWithCost } from "@/lib/schemas";

/** Typed fetch wrappers for every route in docs/API.md. Responses are parsed with the shared zod schemas. */

export class ApiClientError extends Error {
  constructor(
    public code: ApiError["error"]["code"] | "network" | "parse",
    message: string,
    public status: number,
    public details?: unknown,
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

async function call<S extends z.ZodType>(schema: S, path: string, init?: RequestInit): Promise<z.infer<S>> {
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
    });
  } catch (e) {
    throw new ApiClientError("network", e instanceof Error ? e.message : "network error", 0);
  }
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const parsed = ApiError.safeParse(body);
    if (parsed.success) {
      const { code, message, details } = parsed.data.error;
      if (code === "unauthorized" && typeof window !== "undefined" && !location.pathname.startsWith("/login")) {
        location.assign("/login");
      }
      throw new ApiClientError(code, message, res.status, details);
    }
    throw new ApiClientError("internal", `HTTP ${res.status}`, res.status);
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new ApiClientError("parse", "unexpected response shape", res.status, parsed.error.issues);
  return parsed.data;
}

function qs(params: Record<string, string | number | undefined>): string {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") u.set(k, String(v));
  const s = u.toString();
  return s ? `?${s}` : "";
}

export const api = {
  /** 1. GET /api/hotels */
  listHotels: (q: { status?: string; q?: string; verdict?: string } = {}) => call(HotelListResponseWithCost, `/api/hotels${qs(q)}`),
  /** 2. GET /api/hotels/:id */
  getHotel: (id: string) => call(HotelDetailResponse, `/api/hotels/${id}`),
  /** 3. POST /api/hotels/import */
  importHotels: (body: ImportRequest) =>
    call(ImportResponse, "/api/hotels/import", { method: "POST", body: JSON.stringify(body) }),
  /** 4. GET /api/qc/queue */
  reviewQueue: (q: { hotelId?: string; limit?: number } = {}) => call(ReviewQueueResponse, `/api/qc/queue${qs(q)}`),
  /** 5. POST /api/qc */
  qcAction: (body: QcActionInput) => call(QcActionResponse, "/api/qc", { method: "POST", body: JSON.stringify(body) }),
  /** 6. GET /api/jobs */
  listJobs: (q: { status?: JobStatus; type?: JobType; hotelId?: string; limit?: number } = {}) =>
    call(JobsListResponse, `/api/jobs${qs(q)}`),
  /** 7. POST /api/jobs/:id/retry */
  retryJob: (id: string) => call(JobRetryResponse, `/api/jobs/${id}/retry`, { method: "POST" }),
  /** 8. GET /api/runners */
  listRunners: () => call(RunnersResponse, "/api/runners"),
  /** P3: GET /api/costs */
  costs: () => call(CostsResponse, "/api/costs"),
  /** 9. GET /api/clips/:id/url */
  clipUrl: (id: string) => call(SignedUrlResponse, `/api/clips/${id}/url`),
};

import { ImportRequest, ImportResponse } from "@hsa/shared/schemas";
import { importHotels } from "@/lib/db/import";
import { NextResponse } from "next/server";
import { HttpError, ok, route } from "@/lib/server/http";

export const IMPORT_MAX_BYTES = 1_000_000;
export const IMPORT_MAX_ROWS = 2000;
const tooLarge = (message: string) =>
  NextResponse.json({ error: { code: "bad_request", message, details: { maxBytes: IMPORT_MAX_BYTES, maxRows: IMPORT_MAX_ROWS } } }, { status: 413 });

export const dynamic = "force-dynamic";

export const POST = route(async ({ req, db, log }) => {
  const text = await req.text();
  if (text.length > IMPORT_MAX_BYTES * 1.2) return tooLarge("Import too large (max 1 MB)");
  const json: unknown = (() => {
    try { return JSON.parse(text); } catch { throw new HttpError("bad_request", "Body must be JSON"); }
  })();
  const body = ImportRequest.parse(json);
  if ("csv" in body) {
    if (body.csv.length > IMPORT_MAX_BYTES) return tooLarge("CSV too large (max 1 MB)");
    // data rows = non-empty lines minus the header (a trailing newline is not a row)
    const lines = body.csv.split(/\r?\n/).filter((l) => l.trim() !== "").length - 1;
    if (lines > IMPORT_MAX_ROWS) return tooLarge(`Too many rows (max ${IMPORT_MAX_ROWS})`);
  } else if (body.rows.length > IMPORT_MAX_ROWS) return tooLarge(`Too many rows (max ${IMPORT_MAX_ROWS})`);
  const start = body.start ?? true;
  const res = await importHotels(db, body, start);
  log.info({ inserted: res.inserted, skipped: res.skipped.length, errors: res.errors.length, start }, "hotels imported");
  return ok(res, ImportResponse, 201);
});

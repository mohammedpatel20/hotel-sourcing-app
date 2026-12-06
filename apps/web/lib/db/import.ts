import Papa from "papaparse";
import type { z } from "zod";
import { enqueueArgs, HotelImportRow, ImportRequest, type HotelImportRowParsed, type ImportResponse } from "@hsa/shared";
import { check, type Db } from "@/lib/server/http";

export async function importHotels(db: Db, body: z.output<typeof ImportRequest>, start: boolean): Promise<ImportResponse> {
  let raw: unknown[];
  const errors: ImportResponse["errors"] = [];
  if ("csv" in body) {
    const parsed = Papa.parse<Record<string, string>>(body.csv, {
      header: true, skipEmptyLines: true, transformHeader: (h) => h.trim().toLowerCase(),
    });
    raw = parsed.data;
    for (const e of parsed.errors) if (e.row !== undefined) errors.push({ row: e.row + 1, message: e.message });
  } else {
    raw = body.rows;
  }

  const valid: { row: number; data: HotelImportRowParsed }[] = [];
  raw.forEach((r, i) => {
    const res = HotelImportRow.safeParse(r);
    if (res.success) valid.push({ row: i + 1, data: res.data });
    else errors.push({ row: i + 1, message: res.error.issues.map((x) => `${x.path.join(".")}: ${x.message}`).join("; ") });
  });
  errors.sort((a, b) => a.row - b.row);

  const ids = [...new Set(valid.map((v) => v.data.hotel_id))];
  const existing = new Set<string>();
  for (let i = 0; i < ids.length; i += 200) {
    const rows = check(await db.from("hotels").select("portal_id").in("portal_id", ids.slice(i, i + 200)));
    for (const r of rows ?? []) existing.add(r.portal_id);
  }
  const skipped: ImportResponse["skipped"] = [];
  const toInsert: HotelImportRowParsed[] = [];
  for (const { data } of valid) {
    if (existing.has(data.hotel_id)) {
      if (!skipped.some((s) => s.portalId === data.hotel_id)) skipped.push({ portalId: data.hotel_id, reason: "duplicate" });
    } else {
      existing.add(data.hotel_id);
      toInsert.push(data);
    }
  }

  let hotelIds: string[] = [];
  if (toInsert.length) {
    const inserted = (check(
      await db
        .from("hotels")
        .upsert(
          toInsert.map((d) => ({ portal_id: d.hotel_id, name: d.hotel_name, city: d.city, country: d.country, ig_hint: d.ig_hint })),
          { onConflict: "portal_id", ignoreDuplicates: true },
        )
        .select("id, portal_id"),
    )) ?? [];
    hotelIds = inserted.map((h) => h.id);
    const got = new Set(inserted.map((h) => h.portal_id));
    for (const d of toInsert) if (!got.has(d.hotel_id)) skipped.push({ portalId: d.hotel_id, reason: "duplicate" });
    if (start) {
      for (const id of hotelIds) {
        const a = enqueueArgs({ type: "find_account", payload: { hotelId: id } });
        check(await db.rpc("enqueue_job", { ...a, p_dedupe_key: a.p_dedupe_key ?? undefined, p_payload: a.p_payload as never }));
      }
      check(await db.from("hotels").update({ status: "finding" }).in("id", hotelIds));
    }
  }
  check(
    await db.from("events").insert({
      entity: "hotel", entity_id: "import", kind: "import",
      data: { inserted: hotelIds.length, skipped: skipped.length, errors: errors.length, start },
    }),
  );
  return { inserted: hotelIds.length, skipped, errors, hotelIds };
}

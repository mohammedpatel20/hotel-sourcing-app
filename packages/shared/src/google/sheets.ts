import type { sheets_v4 } from "googleapis";

export interface SheetCtx {
  sheets: sheets_v4.Sheets;
  sheetId: string;
}

export const SHEET_HEADER = ["hotel_id", "hotel_name", "city", "country", "ig_links", "folder_url", "file_urls", "exported_at"];

/** Update the row whose column A equals `hotelId`, else append. Returns the A1 range written. Writes header when sheet is empty. */
export async function upsertHotelRow(c: SheetCtx, hotelId: string, values: string[]): Promise<string> {
  const col = await c.sheets.spreadsheets.values.get({ spreadsheetId: c.sheetId, range: "A:A" });
  const ids = (col.data.values ?? []).map((r) => r[0] as string | undefined);
  if (ids.length === 0) {
    await c.sheets.spreadsheets.values.append({
      spreadsheetId: c.sheetId, range: "A1", valueInputOption: "RAW", requestBody: { values: [SHEET_HEADER] },
    });
  }
  const at = ids.findIndex((v, i) => i > 0 && v === hotelId);
  if (at >= 0) {
    const range = `A${at + 1}`;
    await c.sheets.spreadsheets.values.update({
      spreadsheetId: c.sheetId, range, valueInputOption: "RAW", requestBody: { values: [[hotelId, ...values]] },
    });
    return range;
  }
  const res = await c.sheets.spreadsheets.values.append({
    spreadsheetId: c.sheetId, range: "A1", valueInputOption: "RAW", insertDataOption: "INSERT_ROWS",
    requestBody: { values: [[hotelId, ...values]] },
  });
  return res.data.updates?.updatedRange ?? "A:H";
}

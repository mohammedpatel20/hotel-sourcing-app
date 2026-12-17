// Import hotels: paste/upload CSV or read the Client Portal tab via the extension (portal.import) -> web_import_hotels.
import { useRef, useState } from "react";
import Papa from "papaparse";
import { HotelImportRow } from "@hsa/shared/schemas";
import { getBridge } from "../lib/bridge";
import { importHotels, type ImportRow } from "../lib/data";
import { parseIgHandle } from "../lib/format";
import { createLogger } from "../lib/log";
import { useToast } from "./toast";
import { Button, Dialog, Input, Textarea } from "./ui";

const log = createLogger("import");
const PLACEHOLDER = "hotel_id,hotel_name,city,country,ig_hint\nH100,Example Hotel,Lisbon,Portugal,@example";
const MAX_ROWS = 2000;
const MAX_BYTES = 1_000_000;

export function parseCsv(csv: string): { rows: ImportRow[]; errors: string[] } {
  const parsed = Papa.parse<Record<string, string>>(csv, { header: true, skipEmptyLines: true, transformHeader: (h) => h.trim().toLowerCase() });
  const errors = parsed.errors.map((e) => `Row ${(e.row ?? 0) + 1}: ${e.message}`);
  const rows: ImportRow[] = [];
  parsed.data.forEach((r, i) => {
    const res = HotelImportRow.safeParse(r);
    if (res.success) rows.push({ portalId: res.data.hotel_id, name: res.data.hotel_name, city: res.data.city, country: res.data.country, igHint: res.data.ig_hint });
    else errors.push(`Row ${i + 1}: ${res.error.issues.map((x) => `${x.path.join(".")}: ${x.message}`).join("; ")}`);
  });
  return { rows, errors };
}

const EMPTY = { id: "", name: "", city: "", ig: "" };

export function ImportDialog({ onDone }: { onDone: () => void }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [csv, setCsv] = useState("");
  const [portalRows, setPortalRows] = useState<ImportRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [one, setOne] = useState(EMPTY);
  const [result, setResult] = useState<{ inserted: number; skipped: number; errors: string[] } | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  /** Upload button and drag-and-drop share this: .csv only, max 1 MB (row limit is checked on import). */
  async function loadFile(f: File | undefined) {
    if (!f) return;
    if (!/\.csv$/i.test(f.name) && f.type !== "text/csv") return void toast.error("Drop a .csv file");
    if (f.size > MAX_BYTES) return void toast.error("CSV too large (max 1 MB)");
    setCsv(await f.text());
    setResult(null);
  }

  async function submit(rows: ImportRow[], errors: string[]) {
    if (!rows.length) {
      setResult({ inserted: 0, skipped: 0, errors: errors.length ? errors : ["No valid rows"] });
      return;
    }
    if (rows.length > MAX_ROWS) return void toast.error(`Too many rows (max ${MAX_ROWS})`);
    setBusy(true);
    try {
      const r = await importHotels(rows);
      setResult({ ...r, errors });
      toast.success(`Imported ${r.inserted} hotel${r.inserted === 1 ? "" : "s"}`);
      onDone();
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Import failed");
    } finally {
      setBusy(false);
    }
  }

  async function addOne() {
    const ig = one.ig.trim() ? parseIgHandle(one.ig) : null;
    if (one.ig.trim() && !ig) return void toast.error("That is not an Instagram account. Use @name or a profile link.");
    const ok = await submit([{ portalId: one.id.trim(), name: one.name.trim(), city: one.city.trim() || null, country: null, igHint: ig }], []);
    if (ok) setOne(EMPTY);
  }

  async function fromPortal() {
    setBusy(true);
    const started = performance.now();
    try {
      const r = await (await getBridge()).call({ kind: "portal.import" });
      log.info({ kind: "portal.import", ok: r.ok, durationMs: Math.round(performance.now() - started) }, "portal import");
      if (!r.ok) {
        toast.error(r.error.code === "PORTAL_NO_TAB" ? "Open the Client Portal hotel list in a tab first" : `${r.error.code}: ${r.error.message}`);
        return;
      }
      setPortalRows(r.result.rows);
      if (!r.result.rows.length) toast.error("No hotels found on the portal page");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Extension not reachable");
    } finally {
      setBusy(false);
    }
  }

  const close = () => {
    setOpen(false);
    setResult(null);
    setPortalRows(null);
  };

  return (
    <>
      <Button data-testid="import-open" onClick={() => setOpen(true)}>Add hotels</Button>
      <Dialog open={open} onClose={close} title="Add hotels" testId="import-dialog"
        description="Work on new hotels starts right away.">
        <form className="grid grid-cols-2 gap-2" data-testid="add-one" onSubmit={(e) => { e.preventDefault(); void addOne(); }}>
          <Input aria-label="Hotel ID" data-testid="add-id" placeholder="Hotel ID, e.g. H035" value={one.id} onChange={(e) => setOne({ ...one, id: e.target.value })} />
          <Input aria-label="Hotel name" data-testid="add-name" placeholder="Hotel name" value={one.name} onChange={(e) => setOne({ ...one, name: e.target.value })} />
          <Input aria-label="City" data-testid="add-city" placeholder="City" value={one.city} onChange={(e) => setOne({ ...one, city: e.target.value })} />
          <Input aria-label="Instagram account" data-testid="add-ig" placeholder="Instagram @name or link (recommended)" value={one.ig} onChange={(e) => setOne({ ...one, ig: e.target.value })} />
          <Button type="submit" className="col-span-2" data-testid="add-submit" disabled={busy || !one.id.trim() || !one.name.trim()}>{busy ? "Adding..." : "Add this hotel"}</Button>
        </form>
        <p className="mb-1 mt-4 text-xs font-medium">Or many at once: paste or drop a CSV <span className="font-normal text-slate-500">(hotel_id, hotel_name, city, country, ig_hint)</span></p>
        <div
          data-testid="import-drop"
          data-dragging={dragging}
          className={dragging ? "rounded ring-2 ring-blue-400" : undefined}
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes("Files")) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            if (!e.dataTransfer.files.length) return;
            e.preventDefault();
            setDragging(false);
            if (e.dataTransfer.files.length > 1) toast.error("Drop one file at a time; using the first");
            void loadFile(e.dataTransfer.files[0]);
          }}
        >
          <Textarea aria-label="CSV" data-testid="import-csv" rows={5} className="font-mono" placeholder={`${PLACEHOLDER}\n\n(or drop a .csv file here)`} value={csv} onChange={(e) => setCsv(e.target.value)} />
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <input
            ref={file}
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            data-testid="csv-file"
            onChange={(e) => {
              void loadFile(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          <Button variant="outline" size="sm" onClick={() => file.current?.click()}>Upload .csv</Button>
          <Button variant="outline" size="sm" disabled={busy} data-testid="import-portal" onClick={() => void fromPortal()}>Import from Client Portal</Button>
          <Button className="ml-auto" data-testid="import-submit" disabled={busy || !csv.trim()} onClick={() => { const p = parseCsv(csv); void submit(p.rows, p.errors); }}>
            {busy ? "Importing..." : "Import CSV"}
          </Button>
        </div>
        {portalRows && portalRows.length > 0 && (
          <div className="mt-3 rounded border border-slate-200 p-2 text-xs" data-testid="portal-preview">
            <p className="font-medium">{portalRows.length} hotel(s) on the portal page</p>
            <ul className="mt-1 max-h-40 overflow-auto text-slate-600">
              {portalRows.slice(0, 200).map((r) => <li key={r.portalId}><span className="font-mono">{r.portalId}</span> {r.name}</li>)}
            </ul>
            <Button className="mt-2" size="sm" disabled={busy} data-testid="import-portal-submit" onClick={() => void submit(portalRows, [])}>Import these</Button>
          </div>
        )}
        {result && (
          <div className="mt-3 rounded border border-slate-200 bg-slate-50 p-2 text-xs" data-testid="import-result">
            <p>Inserted {result.inserted}, skipped {result.skipped} (already imported), errors {result.errors.length}.</p>
            {result.errors.slice(0, 50).map((er) => <p key={er} className="text-rose-600">{er}</p>)}
          </div>
        )}
      </Dialog>
    </>
  );
}

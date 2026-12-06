"use client";
import { useRef, useState } from "react";
import { Upload } from "lucide-react";
import { toast } from "sonner";
import type { ImportResponse } from "@hsa/shared/schemas";
import { api, ApiClientError } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/input";

const PLACEHOLDER = "hotel_id,hotel_name,city,country,ig_hint\nH100,Example Hotel,Lisbon,Portugal,@example";

export function ImportDialog({ onDone }: { onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [csv, setCsv] = useState("");
  const [start, setStart] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ImportResponse | null>(null);
  const file = useRef<HTMLInputElement>(null);

  async function submit() {
    setBusy(true);
    try {
      const r = await api.importHotels({ csv, start });
      setResult(r);
      toast.success(`Imported ${r.inserted} hotel${r.inserted === 1 ? "" : "s"}`);
      onDone();
    } catch (e) {
      toast.error(e instanceof ApiClientError ? (e.status === 413 ? `${e.message} (limit 1 MB / 2000 rows)` : e.message) : "Import failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setResult(null);
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm"><Upload size={13} />Import</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle className="text-sm font-semibold">Import hotels</DialogTitle>
        <DialogDescription className="mt-1 text-xs text-slate-500">
          Paste CSV or upload a .csv. Columns: hotel_id, hotel_name, city, country, ig_hint.
        </DialogDescription>
        <Textarea
          aria-label="CSV"
          rows={8}
          className="mt-3 font-mono"
          placeholder={PLACEHOLDER}
          value={csv}
          onChange={(e) => setCsv(e.target.value)}
        />
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <input
            ref={file}
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            data-testid="csv-file"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              if (f.size > 1_000_000) return void toast.error("CSV too large (max 1 MB, 2000 rows)");
              setCsv(await f.text());
            }}
          />
          <Button variant="outline" size="sm" onClick={() => file.current?.click()}>Upload .csv</Button>
          <label className="flex items-center gap-1.5 text-xs">
            <input type="checkbox" checked={start} onChange={(e) => setStart(e.target.checked)} />
            Start pipeline now
          </label>
          <Button className="ml-auto" disabled={busy || !csv.trim()} onClick={submit}>
            {busy ? "Importing..." : "Import"}
          </Button>
        </div>
        {result && (
          <div className="mt-3 rounded border border-slate-200 bg-slate-50 p-2 text-xs" data-testid="import-result">
            <p>Inserted {result.inserted}, skipped {result.skipped.length}, errors {result.errors.length}.</p>
            {result.skipped.length > 0 && <p className="text-slate-500">Duplicates: {result.skipped.map((s) => s.portalId).join(", ")}</p>}
            {result.errors.map((er) => (
              <p key={er.row} className="text-rose-600">Row {er.row}: {er.message}</p>
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

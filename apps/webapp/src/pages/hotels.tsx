import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { TOTAL_QUOTA } from "@hsa/shared/rules";
import { isAdmin, useAuth } from "../lib/auth";
import { listHotels, listOpenJobs, listProfiles, RUN_STEPS, runStepOnHotels, stepBlocker, type RunStep } from "../lib/data";
import { useEngine, useNow } from "../lib/engine";
import { igHandle } from "../lib/format";
import { hotelProgress, type OpenJob } from "../lib/progress";
import { useResource } from "../lib/use-resource";
import { ImportDialog } from "../components/import-dialog";
import { NextStep, ProgressLine, Steps } from "../components/hotel-progress";
import { RemoveHotel } from "../components/remove-hotel";
import { Badge, Button, cn, ErrorText, Input, Select } from "../components/ui";
import { useToast } from "../components/toast";

export function HotelsPage() {
  const { session, profile } = useAuth();
  const uid = session!.user.id;
  const admin = isAdmin(profile);
  const toast = useToast();
  const engine = useEngine();
  const now = useNow();
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [step, setStep] = useState<RunStep>("find_account");
  const [running, setRunning] = useState(false);
  const navigate = useNavigate();
  const [scope, setScope] = useState<"mine" | "all">("mine");
  const [q, setQ] = useState("");
  const { data, error, loading, reload } = useResource(
    () => listHotels({ scope, userId: uid, q }),
    [scope, q, uid],
    ["hotels", "clips", "jobs"],
  );
  const openJobs = useResource(() => listOpenJobs(), [], ["jobs"]);
  const jobsOf = useMemo(() => {
    const m = new Map<string, OpenJob[]>();
    for (const j of openJobs.data ?? []) if (j.hotel_id) m.set(j.hotel_id, [...(m.get(j.hotel_id) ?? []), j]);
    return m;
  }, [openJobs.data]);
  const refresh = () => { void reload(); void openJobs.reload(); };
  const profiles = useResource(listProfiles, []);
  const ownerName = useMemo(() => new Map((profiles.data ?? []).map((p) => [p.user_id, p.display_name ?? p.user_id.slice(0, 8)])), [profiles.data]);
  const rows = data ?? [];
  const picked = rows.filter((h) => selected.has(h.id));
  const runnable = picked.filter((h) => !stepBlocker(h, step) && (admin || h.owner_id === uid));
  const reassigning = runnable.filter((h) => h.owner_id !== uid).length;
  const allPicked = rows.length > 0 && rows.every((h) => selected.has(h.id));
  const toggle = (id: string) => setSelected((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const toggleAll = () => setSelected(allPicked ? new Set() : new Set(rows.map((h) => h.id)));

  const onRun = async () => {
    if (reassigning && !window.confirm(`${reassigning} of these hotel(s) are not assigned to you. Assign them to you so this browser can process them?`)) return;
    setRunning(true);
    try {
      const r = await runStepOnHotels(picked, step, uid, admin);
      if (r.queued) {
        toast.success(`Queued "${RUN_STEPS.find((x) => x.id === step)!.label}" for ${r.queued} hotel(s).`);
        await engine.start();
      }
      if (r.skipped.length) toast.error(`Skipped ${r.skipped.length}: ${r.skipped.slice(0, 4).join("; ")}${r.skipped.length > 4 ? "…" : ""}`);
      setSelected(new Set());
      setSelecting(false);
      refresh();
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="mx-auto max-w-5xl space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-1 text-lg font-semibold">Hotels</h1>
        {admin && (
          <div className="flex rounded-md ring-1 ring-slate-300" role="group" aria-label="Scope">
            {(["mine", "all"] as const).map((s) => (
              <button
                key={s}
                type="button"
                data-testid={`scope-${s}`}
                aria-pressed={scope === s}
                onClick={() => setScope(s)}
                className={cn("cursor-pointer px-3 py-1.5 text-xs font-medium first:rounded-l-md last:rounded-r-md", scope === s ? "bg-slate-900 text-white" : "bg-white text-slate-600 hover:bg-slate-100")}
              >
                {s === "mine" ? "Mine" : "Everyone's"}
              </button>
            ))}
          </div>
        )}
        <div className="w-52"><Input aria-label="Search" placeholder="Search name or ID" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        {rows.length > 0 && <Button variant="ghost" data-testid="select-mode" aria-pressed={selecting} onClick={() => { setSelecting((v) => !v); setSelected(new Set()); }}>{selecting ? "Cancel" : "Select several"}</Button>}
        <div className="ml-auto"><ImportDialog onDone={() => { refresh(); void engine.start(); }} /></div>
      </div>

      {selecting && (
        <label className="flex w-fit cursor-pointer items-center gap-2 text-xs"><input type="checkbox" checked={allPicked} onChange={toggleAll} /> Select all</label>
      )}
      {picked.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs" data-testid="run-bar">
          <span className="font-medium">{picked.length} selected</span>
          <Select aria-label="Step to run" className="w-80" value={step} onChange={(e) => setStep(e.target.value as RunStep)} data-testid="run-step">
            {RUN_STEPS.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
          </Select>
          <Button size="sm" data-testid="run-go" disabled={running || runnable.length === 0} onClick={() => void onRun()}>
            {running ? "Queuing…" : `Run on ${runnable.length} hotel${runnable.length === 1 ? "" : "s"}`}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Clear</Button>
          <span className="text-slate-600">
            {RUN_STEPS.find((x) => x.id === step)!.hint}
            {picked.length > runnable.length && ` ${picked.length - runnable.length} can't run this step (busy, no Instagram account, nothing approved${admin ? "" : ", or not yours"}).`}
            {reassigning > 0 && ` ${reassigning} will be assigned to you.`}
          </span>
        </div>
      )}

      {error && <ErrorText>Failed to load hotels: {error.message}</ErrorText>}

      <ul className="space-y-2">
        {rows.map((h) => {
          const mine = h.owner_id === uid;
          const p = hotelProgress(h, jobsOf.get(h.id) ?? [], { running: engine.running, folderReady: engine.folderReady, igLoggedOut: engine.igLoggedOut }, now);
          return (
            <li
              key={h.id}
              data-testid="hotel-row"
              onClick={() => navigate(`/hotels/${h.id}`)}
              className="flex cursor-pointer flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-slate-200 bg-white px-4 py-3 hover:border-slate-400"
            >
              {selecting && (
                <input type="checkbox" aria-label={`Select ${h.portal_id}`} data-testid="hotel-select" checked={selected.has(h.id)} onClick={(e) => e.stopPropagation()} onChange={() => toggle(h.id)} className="cursor-pointer" />
              )}
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <Link to={`/hotels/${h.id}`} className="text-sm font-semibold hover:underline" onClick={(e) => e.stopPropagation()}>{h.name}</Link>
                  <span className="text-xs text-slate-500">{[h.portal_id, h.city, h.ig_handle && `@${igHandle(h.ig_handle)}`].filter(Boolean).join(" · ")}</span>
                  {!mine && <Badge>{h.owner_id ? ownerName.get(h.owner_id) ?? "another user" : "nobody's yet"}</Badge>}
                </div>
                <Steps p={p} />
                {mine ? <ProgressLine p={p} /> : <p className="text-xs text-slate-500">Processed on its owner's computer.</p>}
              </div>
              {h.clips_approved > 0 && <span className="text-xs tabular-nums text-slate-600">{h.clips_approved} of {TOTAL_QUOTA} approved</span>}
              {(mine || admin) && <RemoveHotel hotel={h} compact onRemoved={refresh} />}
              {mine && <NextStep hotelId={h.id} handle={h.ig_handle} p={p} reviewTo={`/hotels/${h.id}`} onDone={refresh} />}
            </li>
          );
        })}
        {!loading && rows.length === 0 && (
          <li className="rounded-lg border border-dashed border-slate-300 bg-white px-4 py-12 text-center text-sm text-slate-600" data-testid="hotels-empty">
            {q ? "No hotel matches your search." : "No hotels yet. Press “Add hotels”: finding the Instagram account, downloading and cutting then run by themselves, and you review the clips."}
          </li>
        )}
        {loading && !data && <li className="py-6 text-center text-xs text-slate-400">Loading...</li>}
      </ul>
    </div>
  );
}

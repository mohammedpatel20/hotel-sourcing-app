// Steps of one hotel + one sentence + one button. Used by the Hotels list and the hotel page.
import { useState } from "react";
import { useNavigate } from "react-router";
import { findAccountAgain, startHotel, setHotelAccount, runNow } from "../lib/data";
import { useEngine } from "../lib/engine";
import { useExtension } from "../lib/extension";
import { parseIgHandle } from "../lib/format";
import { exportHotel } from "../lib/pipeline";
import { STEPS, type NextAction, type Progress } from "../lib/progress";
import { useToast } from "./toast";
import { Button, cn, Input } from "./ui";

const toneText = { work: "text-blue-700", wait: "text-slate-600", you: "text-amber-800", done: "text-emerald-700", bad: "text-rose-700" } as const;
const LABEL: Record<Exclude<NextAction, "account">, string> = {
  start: "Start", run: "Start", retry: "Try now", login: "Log in to Instagram", folder: "Connect folder", review: "Review clips", export: "Export",
};

export function Steps({ p }: { p: Progress }) {
  return (
    <ol className="flex flex-wrap items-center gap-x-1 gap-y-0.5 text-[11px]" aria-label="Progress" data-testid="steps" data-step={p.step}>
      {STEPS.map((s, i) => {
        const done = i < p.step;
        const here = i === p.step;
        return (
          <li key={s} className={cn("flex items-center gap-1", done ? "text-emerald-700" : here ? "font-semibold text-slate-900" : "text-slate-400")} aria-current={here ? "step" : undefined}>
            {i > 0 && <span className="mx-0.5 text-slate-300" aria-hidden>›</span>}
            <span aria-hidden>{done ? "✓" : here ? (p.tone === "bad" || p.tone === "you" ? "!" : "●") : "○"}</span>
            {s}
          </li>
        );
      })}
    </ol>
  );
}

export function ProgressLine({ p }: { p: Progress }) {
  return (
    <p className={cn("flex items-center gap-1.5 text-[13px]", toneText[p.tone])} data-testid="progress-line" data-tone={p.tone}>
      {p.tone === "work" && <span className="inline-block h-2 w-2 shrink-0 animate-pulse rounded-full bg-blue-600" />}
      {p.text}
    </p>
  );
}

/** Paste the hotel's Instagram account (@name or link). */
export function AccountForm({ hotelId, current, onDone }: { hotelId: string; current: string | null; onDone: () => void }) {
  const engine = useEngine();
  const toast = useToast();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const handle = parseIgHandle(value);
  async function save() {
    if (!handle) return;
    setBusy(true);
    try {
      await setHotelAccount(hotelId, handle);
      setValue("");
      await engine.start();
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save the account");
    } finally {
      setBusy(false);
    }
  }
  async function again() {
    setBusy(true);
    try {
      await findAccountAgain(hotelId);
      await engine.start();
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not start the search");
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="flex flex-wrap items-center gap-1.5" data-testid="account-form" onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <div className="w-64"><Input aria-label="Instagram account" data-testid="account-input" placeholder={current ? `Now @${current}. Paste another` : "@hotelname or Instagram link"} value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.stopPropagation()} /></div>
      <Button type="submit" data-testid="account-save" disabled={!handle || busy}>{busy ? "Saving…" : "Use this account"}</Button>
      <Button variant="outline" data-testid="account-refind" disabled={busy} title="Look again: the hotel's website first, then Instagram search" onClick={() => void again()}>Find again</Button>
    </form>
  );
}

export function NextStep({ hotelId, handle, p, reviewTo, onDone }: { hotelId: string; handle: string | null; p: Progress; reviewTo?: string | undefined; onDone: () => void }) {
  const engine = useEngine();
  const ext = useExtension();
  const toast = useToast();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  if (!p.action) return null;
  const { action } = p;

  async function go() {
    if (action === "review") { if (reviewTo) navigate(reviewTo); return; }
    setBusy(true);
    try {
      if (action === "login") await ext.showInstagram();
      else if (action === "folder") await ext.openSettings();
      else {
        if (action === "run") await startHotel(hotelId);
        if (action === "retry" || action === "account") await runNow(hotelId);
        if (action === "export") await exportHotel(hotelId);
        await engine.start();
      }
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "That did not work");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
      {action === "account"
        ? <AccountForm hotelId={hotelId} current={handle} onDone={onDone} />
        : (action !== "review" || reviewTo) && <Button data-testid="next-step" data-action={action} variant={action === "retry" ? "outline" : "default"} disabled={busy || (action === "start" && engine.blocked)} onClick={() => void go()}>{LABEL[action]}</Button>}
      {action === "account" && p.error && <Button variant="outline" disabled={busy} onClick={() => void go()}>Try again</Button>}
    </div>
  );
}

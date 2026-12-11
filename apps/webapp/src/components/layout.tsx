// App shell: nav, extension/version banners, pipeline status bar.
import { Suspense, useState } from "react";
import { NavLink, Outlet, useNavigate } from "react-router";
import { useAuth } from "../lib/auth";
import { useExtension } from "../lib/extension";
import { startPipeline, stopPipeline, useUiPipelineStatus } from "../lib/pipeline";
import { createLogger } from "../lib/log";
import { useToast } from "./toast";
import { Badge, Button, cn } from "./ui";
import { ActivityPanel, useActivity } from "./activity-panel";

const log = createLogger("layout");

function Nav() {
  const { profile, session, signOut } = useAuth();
  const navigate = useNavigate();
  const links = [
    { to: "/", label: "Hotels", end: true },
    { to: "/review", label: "Review" },
    { to: "/jobs", label: "Jobs" },
    ...(profile?.role === "admin" ? [{ to: "/team", label: "Team" }] : []),
    { to: "/settings", label: "Settings" },
  ];
  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white">
      <div className="mx-auto flex h-11 max-w-[1800px] items-center gap-3 px-3">
        <span className="text-sm font-semibold">Hotel Video QC</span>
        <nav className="flex gap-1">
          {links.map((l) => (
            <NavLink
              key={l.to}
              to={l.to}
              end={l.end}
              data-testid={`nav-${l.label.toLowerCase()}`}
              className={({ isActive }) => cn("rounded-md px-2.5 py-1.5 text-xs font-medium", isActive ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100")}
            >
              {l.label}
            </NavLink>
          ))}
        </nav>
        <span className="ml-auto hidden text-[11px] text-slate-500 sm:inline" data-testid="whoami">
          {profile?.display_name ?? session?.user.email} {profile && <Badge>{profile.role}</Badge>}
        </span>
        <Button variant="ghost" size="sm" data-testid="sign-out" onClick={async () => { await signOut(); navigate("/login"); }}>Sign out</Button>
      </div>
    </header>
  );
}

function Banners() {
  const ext = useExtension();
  const items: { tone: "red" | "amber" | "blue"; text: string; action?: { label: string; href?: string; onClick?: () => void } }[] = [];
  if (ext.appTooOld) items.push({ tone: "red", text: "This web app version is too old. Reload the page (Cmd/Ctrl+Shift+R)." });
  if (ext.state === "missing") items.push({ tone: "red", text: "Extension not detected. Install the extension (load unpacked) to process hotels and play clips.", action: ext.meta?.ext_download_url ? { label: "Download", href: ext.meta.ext_download_url } : { label: "Check again", onClick: () => void ext.refresh() } });
  if (ext.state === "error") items.push({ tone: "red", text: `Extension error: ${ext.error}` });
  if (ext.tooOld) items.push({ tone: "red", text: `Extension ${ext.hello?.extVersion} is too old (minimum ${ext.meta?.min_ext_version ?? "?"}). Update it before processing.`, action: ext.meta?.ext_download_url ? { label: "Download update", href: ext.meta.ext_download_url } : undefined });
  else if (ext.updateAvailable) items.push({ tone: "blue", text: `Extension update available: ${ext.meta?.latest_ext_version} (you have ${ext.hello?.extVersion}).`, action: ext.meta?.ext_download_url ? { label: "Download", href: ext.meta.ext_download_url } : undefined });
  if (ext.hello && !ext.hello.folderReady) items.push({ tone: "amber", text: "No working folder chosen in the extension.", action: { label: "Open extension panel", onClick: () => void ext.openSettings() } });
  if (ext.hello && ext.hello.igLoggedIn === false) items.push({ tone: "amber", text: "Not logged into Instagram in this Chrome. Instagram jobs are paused until you log in.", action: { label: "Open extension panel", onClick: () => void ext.openSettings() } });
  if (ext.hello && !ext.hello.webcodecsH264) items.push({ tone: "red", text: "This Chrome cannot encode H.264 (WebCodecs). Clip cutting will fail on this machine." });
  if (!items.length) return null;
  const toneCls = { red: "border-rose-200 bg-rose-50 text-rose-900", amber: "border-amber-200 bg-amber-50 text-amber-900", blue: "border-blue-200 bg-blue-50 text-blue-900" };
  return (
    <div className="mx-auto max-w-[1800px] space-y-1 px-3 pt-2" data-testid="banners">
      {items.map((b) => (
        <div key={b.text} className={cn("flex items-center gap-2 rounded-md border px-3 py-1.5 text-xs", toneCls[b.tone])} role="status">
          <span>{b.text}</span>
          {b.action && (b.action.href
            ? <a href={b.action.href} target="_blank" rel="noreferrer" className="ml-auto shrink-0 cursor-pointer rounded-md border border-current bg-white/60 px-2.5 py-0.5 font-medium no-underline hover:bg-white">{b.action.label}</a>
            : <button type="button" className="ml-auto shrink-0 cursor-pointer rounded-md border border-current bg-white/60 px-2.5 py-0.5 font-medium no-underline hover:bg-white" onClick={b.action.onClick}>{b.action.label}</button>)}
        </div>
      ))}
    </div>
  );
}

function StatusBar() {
  const { session } = useAuth();
  const ext = useExtension();
  const toast = useToast();
  const status = useUiPipelineStatus();
  const [busy, setBusy] = useState(false);
  const [showActivity, setShowActivity] = useState(false);
  const activity = useActivity();
  const last = activity[activity.length - 1];
  const problems = activity.filter((e) => e.level === "error").length;
  const blocked = ext.state !== "ok" || ext.tooOld || ext.appTooOld;

  async function toggle() {
    if (!session) return;
    setBusy(true);
    try {
      if (status.running) await stopPipeline();
      else await startPipeline(session.user.id);
    } catch (e) {
      log.error({ err: e }, "pipeline toggle failed");
      toast.error(e instanceof Error ? e.message : "Pipeline failed to start");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
    {showActivity && <ActivityPanel onClose={() => setShowActivity(false)} />}
    <div
      data-testid="status-bar"
      data-running={status.running ? "true" : "false"}
      className={cn("fixed inset-x-0 bottom-0 z-30 border-t px-3 py-1.5 text-xs", status.running ? "border-blue-300 bg-blue-600 text-white" : "border-slate-200 bg-white text-slate-600")}
    >
      <div className="mx-auto flex max-w-[1800px] items-center gap-3">
        {status.running ? (
          <>
            <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-white" />
            <span className="font-medium" data-testid="pipeline-state" data-state={status.state}>Processing — keep this tab open</span>
            {status.detail && <span className="opacity-80">{status.detail}</span>}
          </>
        ) : (
          <span>{blocked ? "Processing unavailable (see banner above)" : "Processing stopped"}</span>
        )}
        {status.running && <span className="opacity-80" data-testid="pipeline-counts">done {status.counts.done} · failed {status.counts.failed}</span>}
        {last && (
          <span className="min-w-0 flex-1 truncate opacity-80" title={`${last.msg} ${last.detail}`} data-testid="activity-last">
            Last: {last.msg}
          </span>
        )}
        <Button
          size="sm"
          variant="outline"
          className="text-slate-900"
          data-testid="activity-toggle"
          aria-expanded={showActivity}
          onClick={() => setShowActivity((v) => !v)}
        >
          Activity{problems ? ` (${problems} error${problems === 1 ? "" : "s"})` : ""}
        </Button>
        <span className="ml-auto text-[11px] opacity-80">{ext.mode === "mock" ? "mock extension" : ext.hello ? `ext ${ext.hello.extVersion}` : ""}</span>
        <Button
          size="sm"
          variant={status.running ? "outline" : "default"}
          className={status.running ? "text-slate-900" : ""}
          data-testid="pipeline-toggle"
          disabled={busy || (!status.running && blocked)}
          onClick={() => void toggle()}
        >
          {status.running ? "Stop" : "Start processing"}
        </Button>
      </div>
    </div>
    </>
  );
}

export function AppLayout() {
  return (
    <>
      <Nav />
      <Banners />
      <main className="mx-auto max-w-[1800px] p-3 pb-14">
        <Suspense fallback={<p className="text-xs text-slate-400">Loading...</p>}>
          <Outlet />
        </Suspense>
      </main>
      <StatusBar />
    </>
  );
}

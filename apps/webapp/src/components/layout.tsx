// App shell: nav, "what needs you" list, and one status line that says what is happening right now.
import { Suspense, useState } from "react";
import { NavLink, Outlet, useNavigate } from "react-router";
import { useAuth } from "../lib/auth";
import { hotelsBrief } from "../lib/data";
import { EngineProvider, useEngine, useNow } from "../lib/engine";
import { useExtension } from "../lib/extension";
import { countdown } from "../lib/format";
import { stopPipeline } from "../lib/pipeline";
import { doing } from "../lib/progress";
import { useResource } from "../lib/use-resource";
import { createLogger } from "../lib/log";
import { useToast } from "./toast";
import { Button, cn } from "./ui";
import { ActivityPanel } from "./activity-panel";

const log = createLogger("layout");

function Nav() {
  const { profile, session, signOut } = useAuth();
  const navigate = useNavigate();
  const main = [{ to: "/", label: "Hotels", end: true }, { to: "/review", label: "Review" }];
  const more = [{ to: "/jobs", label: "Jobs" }, ...(profile?.role === "admin" ? [{ to: "/team", label: "Team" }] : []), { to: "/settings", label: "Settings" }];
  const link = (l: { to: string; label: string; end?: boolean }, small: boolean) => (
    <NavLink
      key={l.to}
      to={l.to}
      end={l.end ?? false}
      data-testid={`nav-${l.label.toLowerCase()}`}
      className={({ isActive }) => cn("rounded-md font-medium", small ? "px-2 py-1 text-xs" : "px-3 py-1.5 text-[13px]", isActive ? "bg-slate-900 text-white" : small ? "text-slate-500 hover:bg-slate-100" : "text-slate-700 hover:bg-slate-100")}
    >
      {l.label}
    </NavLink>
  );
  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white">
      <div className="mx-auto flex h-12 max-w-[1400px] items-center gap-3 px-3">
        <span className="hidden text-sm font-semibold sm:inline">Hotel Videos</span>
        <nav className="flex gap-1">{main.map((l) => link(l, false))}</nav>
        <nav className="ml-auto flex gap-0.5" aria-label="More">{more.map((l) => link(l, true))}</nav>
        <span className="hidden text-xs text-slate-500 md:inline" data-testid="whoami">{profile?.display_name ?? session?.user.email}</span>
        <Button variant="ghost" size="sm" data-testid="sign-out" onClick={async () => { await stopPipeline().catch(() => undefined); await signOut(); navigate("/login"); }}>Sign out</Button>
      </div>
    </header>
  );
}

/** Only what needs the user, most important first; each with one thing to do. Nothing to fix = not shown. */
function Banners() {
  const ext = useExtension();
  const { status, igLoggedOut } = useEngine();
  const h = ext.hello;
  const panel = (label: string) => ({ label, onClick: () => void ext.openSettings() });
  const items: { tone: "red" | "amber" | "gray"; text: string; action?: { label: string; href?: string; onClick?: () => void } }[] = [];
  if (ext.appTooOld) items.push({ tone: "red", text: "This page is out of date.", action: { label: "Reload page", onClick: () => location.reload() } });
  if (ext.state === "missing") items.push({ tone: "red", text: "The Chrome extension is not answering. Open chrome://extensions, make sure “Hotel Sourcing media engine” is on, press its ↻ button, then reload this page.", action: ext.meta?.ext_download_url ? { label: "Download extension", href: ext.meta.ext_download_url } : { label: "Check again", onClick: () => void ext.refresh() } });
  else if (ext.state === "error") items.push({ tone: "red", text: `The Chrome extension reported a problem: ${ext.error}`, action: { label: "Check again", onClick: () => void ext.refresh() } });
  else if (ext.tooOld) items.push({ tone: "red", text: `The Chrome extension is an old version (${h?.extVersion}). Open chrome://extensions, press ↻ on “Hotel Sourcing media engine”, then reload this page.`, ...(ext.meta?.ext_download_url ? { action: { label: "Download extension", href: ext.meta.ext_download_url } } : {}) });
  if (h && !ext.tooOld && igLoggedOut) items.push({ tone: "amber", text: "You are logged out of Instagram. Log in to continue finding and downloading videos.", action: { label: "Log in to Instagram", onClick: () => void ext.showInstagram() } });
  if (h && !ext.tooOld && !h.folderReady) items.push(h.folderName
    ? { tone: "gray", text: `Folder “${h.folderName}” is disconnected (Chrome does this after a restart unless you chose “Allow on every visit”). Work goes on; clips are copied in when you reconnect, and export waits for it.`, action: panel("Reconnect folder") }
    : { tone: "amber", text: "Choose the folder on your computer where finished clips are saved.", action: panel("Choose folder") });
  if (h && !ext.tooOld && h.webAccess === false) items.push({ tone: "gray", text: "Tip: let the extension read hotel websites, so it finds each hotel's real Instagram from the link on its own website.", action: panel("Allow in the extension") });
  if (h && !h.webcodecsH264) items.push({ tone: "red", text: "This Chrome cannot make MP4 clips on this computer. Update Chrome or use another computer." });
  if (status.aiTestMode && ext.mode !== "mock") items.push({ tone: "gray", text: "Test mode: the AI is off. Videos are real, but which reels are picked and how they are cut is placeholder, not a real choice." });
  if (!items.length) return null;
  const toneCls = { red: "border-rose-200 bg-rose-50 text-rose-900", amber: "border-amber-200 bg-amber-50 text-amber-900", gray: "border-slate-200 bg-slate-100 text-slate-700" };
  const btn = "ml-auto shrink-0 cursor-pointer rounded-md border border-current bg-white/70 px-3 py-1 font-medium no-underline hover:bg-white";
  return (
    <div className="mx-auto max-w-[1400px] space-y-1.5 px-3 pt-3" data-testid="banners">
      {items.map((b) => (
        <div key={b.text} className={cn("flex items-center gap-3 rounded-lg border px-3 py-2 text-[13px]", toneCls[b.tone])} role="status">
          <span>{b.text}</span>
          {b.action && (b.action.href
            ? <a href={b.action.href} target="_blank" rel="noreferrer" className={btn}>{b.action.label}</a>
            : <button type="button" className={btn} onClick={b.action.onClick}>{b.action.label}</button>)}
        </div>
      ))}
    </div>
  );
}

const PAUSE_WHY: Record<string, string> = {
  challenge: "Instagram wants you to confirm it's you. Open Instagram and do that",
  rate_limited: "Instagram asked us to slow down",
  budget: "Today's safe Instagram limit is used up",
  no_tab: "The Instagram tab was closed",
};

function StatusBar() {
  const engine = useEngine();
  const ext = useExtension();
  const toast = useToast();
  const now = useNow();
  const { status, running, blocked } = engine;
  const [details, setDetails] = useState(false);
  const hotels = useResource(hotelsBrief, [], ["hotels"]);
  const hotel = hotels.data?.find((h) => h.id === status.job?.hotelId);

  let dot = "bg-slate-400";
  let text: string;
  if (ext.state === "checking") text = "Connecting to the Chrome extension…";
  else if (blocked) { dot = "bg-rose-500"; text = "Stopped: fix the problem shown at the top."; }
  else if (!running) text = "Paused. Press Start and keep this tab open.";
  else if (status.otherTab) text = "Working in another tab of this browser.";
  else if (status.job) { dot = "animate-pulse bg-blue-600"; text = `${doing(status.job.type)}${hotel ? ` · ${hotel.name}` : ""}…`; }
  else if (status.state === "error") { dot = "bg-rose-500"; text = `Problem: ${status.message}. Trying again by itself.`; }
  else if (engine.igLoggedOut) { dot = "bg-amber-500"; text = "Waiting for you to log in to Instagram."; }
  else if (status.igPausedUntil && Date.parse(status.igPausedUntil) > now) { dot = "bg-amber-500"; text = `${PAUSE_WHY[status.igReason ?? ""] ?? "Instagram work is paused for safety"}. Continues in ${countdown(status.igPausedUntil, now)}.`; }
  else { dot = "bg-emerald-500"; text = "On. Nothing to do right now."; }

  async function toggle() {
    try {
      await (running ? engine.stop() : engine.start());
    } catch (e) {
      log.error({ err: e }, "pipeline toggle failed");
      toast.error(e instanceof Error ? e.message : "Could not start");
    }
  }

  return (
    <>
      {details && <ActivityPanel onClose={() => setDetails(false)} />}
      <div data-testid="status-bar" data-running={running ? "true" : "false"} className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-300 bg-white px-3 py-2 text-[13px]">
        <div className="mx-auto flex max-w-[1400px] items-center gap-3">
          <span className={cn("inline-block h-2.5 w-2.5 shrink-0 rounded-full", dot)} />
          <span className="min-w-0 flex-1 truncate font-medium" data-testid="now" title={text}>{text}</span>
          <Button variant="ghost" data-testid="activity-toggle" aria-expanded={details} onClick={() => setDetails((v) => !v)}>Details</Button>
          <Button variant={running ? "outline" : "default"} data-testid="pipeline-toggle" disabled={engine.busy || (!running && blocked)} onClick={() => void toggle()}>
            {running ? "Pause" : "Start"}
          </Button>
        </div>
      </div>
    </>
  );
}

export function AppLayout() {
  return (
    <EngineProvider>
      <Nav />
      <Banners />
      <main className="mx-auto max-w-[1400px] p-3 pb-16">
        <Suspense fallback={<p className="text-xs text-slate-400">Loading...</p>}>
          <Outlet />
        </Suspense>
      </main>
      <StatusBar />
    </EngineProvider>
  );
}

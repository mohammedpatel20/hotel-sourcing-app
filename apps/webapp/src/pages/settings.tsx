import { useEffect, useState } from "react";
import { useAuth } from "../lib/auth";
import { APP_VERSION, EXTENSION_ID, PROTOCOL_VERSION } from "../lib/bridge";
import { useExtension } from "../lib/extension";
import { myWorkers } from "../lib/data";
import { useResource } from "../lib/use-resource";
import { WorkerCard } from "../components/worker-card";
import { Badge, Button } from "../components/ui";

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (<><dt className="text-slate-500">{k}</dt><dd>{children}</dd></>);
}

export function SettingsPage() {
  const { session, profile } = useAuth();
  const ext = useExtension();
  const workers = useResource(() => myWorkers(session!.user.id), [session?.user.id], ["workers"]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, []);
  const h = ext.hello;
  const yesNo = (v: boolean | null | undefined, unknown = "unknown") => (v == null ? <Badge>{unknown}</Badge> : v ? <Badge tone="green">yes</Badge> : <Badge tone="red">no</Badge>);

  return (
    <div className="grid max-w-4xl grid-cols-1 gap-3 md:grid-cols-2">
      <section className="rounded-lg border border-slate-200 bg-white p-3" data-testid="settings-extension">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold">Extension</h2>
          <Badge tone={ext.state === "ok" ? (ext.tooOld ? "red" : "green") : ext.state === "checking" ? "gray" : "red"} data-testid="ext-state">
            {ext.state === "ok" ? (ext.tooOld ? "update required" : "connected") : ext.state}
          </Badge>
          <Button size="sm" variant="ghost" className="ml-auto" onClick={() => void ext.refresh()}>Check again</Button>
        </div>
        <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
          <Row k="Mode">{ext.mode ?? "-"}</Row>
          <Row k="Extension ID"><span className="font-mono text-[11px]">{EXTENSION_ID || "(not set)"}</span></Row>
          <Row k="Version">{h?.extVersion ?? "-"}</Row>
          <Row k="Protocol">{h ? `${h.protocol} (app ${PROTOCOL_VERSION})` : "-"}</Row>
          <Row k="Latest / minimum">{ext.meta?.latest_ext_version ?? "-"} / {ext.meta?.min_ext_version ?? "-"}</Row>
          <Row k="H.264 encoding">{yesNo(h?.webcodecsH264)}</Row>
          {ext.error && <Row k="Error"><span className="text-rose-600">{ext.error}</span></Row>}
        </dl>
        {ext.meta?.ext_download_url && (
          <a href={ext.meta.ext_download_url} target="_blank" rel="noreferrer" className="mt-2 inline-block text-xs text-blue-700 underline">Download latest extension</a>
        )}
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-3" data-testid="settings-folder">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold">Working folder</h2>
          {yesNo(h?.folderReady)}
        </div>
        <p className="mt-2 text-xs">{h?.folderName ? <>Folder: <span className="font-mono">{h.folderName}</span></> : "No folder chosen."}</p>
        <p className="mt-1 text-[11px] text-slate-500">Finished clips (clips/) and exports (export/) are saved here. If Chrome disconnects it, work continues and the clips are copied in when you reconnect.</p>
        <Button size="sm" className="mt-2" data-testid="open-ext-settings" disabled={ext.state !== "ok"} onClick={() => void ext.openSettings()}>Open extension panel</Button>
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-3" data-testid="settings-ig">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold">Instagram</h2>
          {yesNo(h?.igLoggedIn, "not checked yet")}
        </div>
        <p className="mt-1 text-[11px] text-slate-500">Uses your own Instagram login in this Chrome. Daily request budget and pauses are per user.</p>
        <div className="mt-2 grid grid-cols-1 gap-2">
          {(workers.data ?? []).map((w) => <WorkerCard key={w.id} w={w} now={now} />)}
          {workers.data?.length === 0 && <p className="text-xs text-slate-500">No worker registered yet (start processing once).</p>}
        </div>
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-3" data-testid="settings-app">
        <h2 className="text-sm font-semibold">App</h2>
        <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
          <Row k="App version">{APP_VERSION}</Row>
          <Row k="Minimum app version">{ext.meta?.min_app_version ?? "-"}</Row>
          <Row k="Signed in as">{session?.user.email}</Row>
          <Row k="Role">{profile?.role ?? "-"}</Row>
          <Row k="LLM mode">{import.meta.env.VITE_LLM_MODE ?? "live"}</Row>
        </dl>
      </section>
    </div>
  );
}

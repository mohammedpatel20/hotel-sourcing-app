import { useMemo, useState } from "react";
import { Navigate } from "react-router";
import { useAuth } from "../lib/auth";
import { SUPABASE_URL } from "../lib/supabase";
import { assignHotel, hotelsBrief, listProfiles, ROLES, updateProfile, userCosts } from "../lib/data";
import { usd } from "../lib/format";
import { useResource } from "../lib/use-resource";
import type { Role } from "../lib/types";
import { useToast } from "../components/toast";
import { Badge, Button, ErrorText, Input, Select } from "../components/ui";

/** Supabase dashboard page where admins invite users (hosted: supabase.com; local: Studio on :55323). */
function inviteUrl(): string | null {
  try {
    const u = new URL(SUPABASE_URL);
    const ref = /^([a-z0-9]+)\.supabase\.co$/.exec(u.hostname)?.[1];
    if (ref) return `https://supabase.com/dashboard/project/${ref}/auth/users`;
    if (u.hostname === "127.0.0.1" || u.hostname === "localhost") return `http://${u.hostname}:55323/project/default/auth/users`;
  } catch {
    /* not configured */
  }
  return null;
}

export function TeamPage() {
  const { profile, session } = useAuth();
  const toast = useToast();
  const profiles = useResource(listProfiles, [], ["profiles"]);
  const hotels = useResource(hotelsBrief, [], ["hotels"]);
  const costs = useResource(userCosts, []);
  const [hq, setHq] = useState("");
  const [target, setTarget] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const costByUser = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of costs.data ?? []) m.set(c.user_id, (m.get(c.user_id) ?? 0) + c.cost_usd);
    return m;
  }, [costs.data]);
  const hotelCount = useMemo(() => {
    const m = new Map<string, number>();
    for (const h of hotels.data ?? []) if (h.owner_id) m.set(h.owner_id, (m.get(h.owner_id) ?? 0) + 1);
    return m;
  }, [hotels.data]);
  const nameOf = (id: string | null) => (id ? (profiles.data ?? []).find((p) => p.user_id === id)?.display_name ?? id.slice(0, 8) : "-");

  if (profile?.role !== "admin") return <Navigate to="/" replace />;

  async function run(key: string, fn: () => Promise<void>, ok: string) {
    setBusy(key);
    try {
      await fn();
      toast.success(ok);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(null);
      void profiles.reload();
      void hotels.reload();
    }
  }

  const term = hq.trim().toLowerCase();
  const hotelRows = (hotels.data ?? []).filter((h) => !term || h.name.toLowerCase().includes(term) || h.portal_id.toLowerCase().includes(term)).slice(0, 200);
  const activeProfiles = (profiles.data ?? []).filter((p) => p.active);
  // Inactive first (new invitees waiting for activation), then by join date.
  const sortedProfiles = [...(profiles.data ?? [])].sort((a, b) => Number(a.active) - Number(b.active) || a.created_at.localeCompare(b.created_at));
  const inactiveCount = sortedProfiles.filter((p) => !p.active).length;
  const dashboard = inviteUrl();

  return (
    <div className="space-y-4">
      <section className="space-y-2">
        <h1 className="text-sm font-semibold">Team</h1>
        <div className="space-y-1 rounded-lg border border-blue-200 bg-blue-50 p-2.5 text-[11px] text-slate-700" data-testid="team-invite-help">
          <p className="font-medium">Add a team member</p>
          <ol className="list-decimal space-y-0.5 pl-4">
            <li>
              Supabase dashboard {"->"} Authentication {"->"} Users {"->"} <b>Add user {"->"} Send invitation</b>
              {dashboard && <> (<a href={dashboard} target="_blank" rel="noreferrer noopener" className="text-blue-600 underline" data-testid="team-invite-link">open</a>)</>}.
            </li>
            <li>They open the email link and choose a password (or use "Forgot password?" on the sign-in page).</li>
            <li>They appear below as <b>inactive</b>: set the role and tick <b>Active</b>. Until then they cannot use the app.</li>
          </ol>
        </div>
        {inactiveCount > 0 && (
          <p className="text-[11px] font-medium text-amber-700" data-testid="team-pending-count">{inactiveCount} user{inactiveCount === 1 ? "" : "s"} waiting for activation (or deactivated).</p>
        )}
        {profiles.error && <ErrorText>{profiles.error.message}</ErrorText>}
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full min-w-[640px] text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
              <tr><th className="px-2.5 py-1.5">Name</th><th className="px-2.5 py-1.5">Role</th><th className="px-2.5 py-1.5">Active</th><th className="px-2.5 py-1.5 text-right">Hotels</th><th className="px-2.5 py-1.5 text-right">LLM cost</th></tr>
            </thead>
            <tbody>
              {sortedProfiles.map((p) => (
                <tr key={p.user_id} data-testid="profile-row" data-active={p.active} className={`border-b border-slate-100 last:border-0${p.active ? "" : " bg-amber-50"}`}>
                  <td className="px-2.5 py-1.5">
                    {p.display_name ?? p.user_id.slice(0, 8)} {p.user_id === session?.user.id && <Badge tone="blue">me</Badge>}
                    {!p.active && <Badge tone="amber" data-testid="profile-inactive">inactive</Badge>}
                  </td>
                  <td className="px-2.5 py-1.5">
                    <Select aria-label="Role" data-testid="profile-role" className="w-28" value={p.role} disabled={busy !== null || p.user_id === session?.user.id}
                      onChange={(e) => void run(p.user_id, () => updateProfile(p.user_id, { role: e.target.value as Role }), "Role updated")}>
                      {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                    </Select>
                  </td>
                  <td className="px-2.5 py-1.5">
                    <input type="checkbox" aria-label="Active" checked={p.active} disabled={busy !== null || p.user_id === session?.user.id}
                      onChange={(e) => void run(p.user_id, () => updateProfile(p.user_id, { active: e.target.checked }), e.target.checked ? "Activated" : "Deactivated")} />
                  </td>
                  <td className="px-2.5 py-1.5 text-right tabular-nums">{hotelCount.get(p.user_id) ?? 0}</td>
                  <td className="px-2.5 py-1.5 text-right tabular-nums">{usd(costByUser.get(p.user_id) ?? 0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-2">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold">Reassign hotels</h2>
          <Input aria-label="Search hotels" placeholder="Search name or ID" className="w-56" value={hq} onChange={(e) => setHq(e.target.value)} />
        </div>
        <p className="text-[11px] text-slate-500">The new owner re-downloads reels and re-cuts clips on their computer (raw files are marked not local; running jobs are requeued).</p>
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full min-w-[640px] text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
              <tr><th className="px-2.5 py-1.5">ID</th><th className="px-2.5 py-1.5">Name</th><th className="px-2.5 py-1.5">Status</th><th className="px-2.5 py-1.5">Owner</th><th className="px-2.5 py-1.5">Reassign to</th></tr>
            </thead>
            <tbody>
              {hotelRows.map((h) => (
                <tr key={h.id} data-testid="assign-row" className="border-b border-slate-100 last:border-0">
                  <td className="px-2.5 py-1.5 font-mono">{h.portal_id}</td>
                  <td className="px-2.5 py-1.5">{h.name}</td>
                  <td className="px-2.5 py-1.5">{h.status.replaceAll("_", " ")}</td>
                  <td className="px-2.5 py-1.5">{nameOf(h.owner_id)}</td>
                  <td className="px-2.5 py-1.5">
                    <div className="flex gap-1">
                      <Select aria-label="New owner" data-testid="assign-owner" className="w-40" value={target[h.id] ?? ""} onChange={(e) => setTarget((t) => ({ ...t, [h.id]: e.target.value }))}>
                        <option value="">Choose...</option>
                        {activeProfiles.filter((p) => p.user_id !== h.owner_id).map((p) => <option key={p.user_id} value={p.user_id}>{p.display_name ?? p.user_id.slice(0, 8)}</option>)}
                      </Select>
                      <Button size="sm" variant="outline" data-testid="assign-submit" disabled={!target[h.id] || busy !== null}
                        onClick={() => void run(h.id, () => assignHotel(h.id, target[h.id]!), `Reassigned ${h.portal_id}`)}>Assign</Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

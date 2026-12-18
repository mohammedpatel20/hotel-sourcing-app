-- W1.2 browser app: schema additions + RLS rewrite (docs/web/TASKS_WEB.md "ARC", docs/web/DATA.md).
-- The browser is the worker: no service-role key in the app. Ownership = hotels.owner_id = auth.uid(), admin can do all.
-- service_role keeps bypassing RLS, so the MVP worker / tests keep working.

-- profiles -----------------------------------------------------------------
create table public.profiles (
  user_id       uuid primary key references auth.users(id) on delete cascade,
  display_name  text,
  role          text not null default 'sourcer' check (role in ('admin','reviewer','sourcer')),
  active        boolean not null default true,
  created_at    timestamptz not null default now()
);

create or replace function public.is_team_member() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where user_id = auth.uid() and active);
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where user_id = auth.uid() and active and role = 'admin');
$$;

-- New auth user -> profile. Invite-only team: new users start inactive (admin activates them in Team),
-- except the very first user of a project (bootstrap admin, also the MVP seed admin after a db reset).
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare first_user boolean;
begin
  first_user := not exists (select 1 from public.profiles where role = 'admin');
  insert into public.profiles (user_id, display_name, role, active)
  values (new.id, coalesce(nullif(new.raw_user_meta_data->>'display_name', ''), split_part(new.email, '@', 1)),
          case when first_user then 'admin' else 'sourcer' end, first_user)
  on conflict (user_id) do nothing;
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Backfill users that existed before this migration (local dev): oldest user = admin, others inactive sourcers.
insert into public.profiles (user_id, display_name, role, active)
select u.id, split_part(u.email, '@', 1),
       case when row_number() over (order by u.created_at, u.id) = 1 then 'admin' else 'sourcer' end,
       row_number() over (order by u.created_at, u.id) = 1
  from auth.users u
 where not exists (select 1 from public.profiles p where p.user_id = u.id);

-- column additions ------------------------------------------------------------
alter table public.hotels add column owner_id uuid references auth.users(id) on delete set null default auth.uid();
create index hotels_owner_idx on public.hotels (owner_id);

alter table public.reels add column raw_local boolean not null default false;

alter table public.clips
  add column local_name  text,
  add column sha256      text,
  add column poster_b64  text check (poster_b64 is null or char_length(poster_b64) <= 60000),
  add column reject_code text;
-- clips.size_bytes already exists (MVP).

alter table public.events add column user_id uuid references auth.users(id) on delete set null default auth.uid();
create index events_user_kind_idx on public.events (user_id, kind, created_at);

-- Caller owns the hotel (active team member) or is admin. Used by RLS and the web_* RPCs.
create or replace function public.owns_hotel(p_hotel_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_admin()
      or (public.is_team_member()
          and exists (select 1 from public.hotels where id = p_hotel_id and owner_id = auth.uid()));
$$;

-- workers (one row per browser session; replaces runners for the web app) --------
create table public.workers (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null default auth.uid() references auth.users(id) on delete cascade,
  browser          text,
  ext_version      text,
  app_version      text,
  last_seen        timestamptz not null default now(),
  ig_status        text not null default 'unknown' check (ig_status in ('ok','logged_out','challenge','rate_limited','unknown')),
  ig_paused_until  timestamptz,
  requests_day     date not null default current_date,
  requests_today   int not null default 0 check (requests_today >= 0),
  daily_budget     int not null default 300 check (daily_budget >= 0),
  created_at       timestamptz not null default now()
);
create index workers_user_idx on public.workers (user_id);

-- app_secrets / app_meta -----------------------------------------------------------
create table public.app_secrets (
  name        text primary key,
  value       text not null,
  updated_at  timestamptz not null default now()
);
create trigger app_secrets_updated_at before update on public.app_secrets
  for each row execute function public.set_updated_at();

create table public.app_meta (
  id                  int primary key default 1 check (id = 1),
  min_ext_version     text,
  latest_ext_version  text,
  ext_download_url    text,
  min_app_version     text
);

-- RLS --------------------------------------------------------------------------------
alter table public.profiles    enable row level security;
alter table public.workers     enable row level security;
alter table public.app_secrets enable row level security;
alter table public.app_meta    enable row level security;

-- MVP "authenticated = everything" policies are replaced.
drop policy if exists admin_all on public.hotels;
drop policy if exists admin_all on public.reels;
drop policy if exists admin_all on public.clips;
drop policy if exists admin_all on public.jobs;
drop policy if exists admin_all on public.runners;
drop policy if exists admin_all on public.events;

-- admin: everything on every table
create policy admin_all on public.hotels      for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy admin_all on public.reels       for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy admin_all on public.clips       for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy admin_all on public.jobs        for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy admin_all on public.runners     for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy admin_all on public.events      for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy admin_all on public.profiles    for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy admin_all on public.workers     for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy admin_all on public.app_secrets for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy admin_all on public.app_meta    for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- team read
create policy team_select on public.hotels   for select to authenticated using (public.is_team_member());
create policy team_select on public.reels    for select to authenticated using (public.is_team_member());
create policy team_select on public.clips    for select to authenticated using (public.is_team_member());
create policy team_select on public.jobs     for select to authenticated using (public.is_team_member());
create policy team_select on public.events   for select to authenticated using (public.is_team_member());
create policy team_select on public.profiles for select to authenticated using (public.is_team_member());
create policy team_select on public.workers  for select to authenticated using (public.is_team_member());
create policy own_select  on public.profiles for select to authenticated using (user_id = auth.uid());
create policy team_select on public.app_secrets for select to authenticated using (public.is_team_member());
create policy auth_select on public.app_meta for select to authenticated using (true);

-- owner writes (pipeline). Owner cannot hand the hotel to someone else (web_assign_hotel is admin only).
create policy owner_insert on public.hotels for insert to authenticated
  with check (public.is_team_member() and owner_id = auth.uid());
create policy owner_update on public.hotels for update to authenticated
  using (public.is_team_member() and owner_id = auth.uid())
  with check (public.is_team_member() and owner_id = auth.uid());

create policy owner_insert on public.reels for insert to authenticated with check (public.owns_hotel(hotel_id));
create policy owner_update on public.reels for update to authenticated
  using (public.owns_hotel(hotel_id)) with check (public.owns_hotel(hotel_id));
create policy owner_insert on public.clips for insert to authenticated with check (public.owns_hotel(hotel_id));
create policy owner_update on public.clips for update to authenticated
  using (public.owns_hotel(hotel_id)) with check (public.owns_hotel(hotel_id));

create policy owner_insert on public.events for insert to authenticated
  with check (public.is_team_member() and user_id = auth.uid() and (hotel_id is null or public.owns_hotel(hotel_id)));

-- workers: own rows (RPCs do the real work)
create policy own_insert on public.workers for insert to authenticated
  with check (public.is_team_member() and user_id = auth.uid());
create policy own_update on public.workers for update to authenticated
  using (user_id = auth.uid()) with check (public.is_team_member() and user_id = auth.uid());

-- grants: anon gets nothing anywhere in public --------------------------------------------
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on sequences from anon;
grant select, insert, update, delete on public.profiles, public.workers, public.app_secrets, public.app_meta to authenticated;
grant all on public.profiles, public.workers, public.app_secrets, public.app_meta to service_role;

revoke all on function public.is_team_member() from public, anon;
revoke all on function public.is_admin() from public, anon;
revoke all on function public.owns_hotel(uuid) from public, anon;
revoke all on function public.handle_new_user() from public, anon, authenticated;
grant execute on function public.is_team_member() to authenticated, service_role;
grant execute on function public.is_admin() to authenticated, service_role;
grant execute on function public.owns_hotel(uuid) to authenticated, service_role;

-- views ----------------------------------------------------------------------------------
-- hotel_summary gets owner_id (appended column).
create or replace view public.hotel_summary with (security_invoker = true) as
  select h.id, h.portal_id, h.name, h.city, h.country, h.ig_handle, h.ig_account_type, h.verdict, h.status, h.coverage,
         coalesce(c.total, 0)::int         as clips_total,
         coalesce(c.pending, 0)::int       as clips_pending,
         coalesce(c.approved, 0)::int      as clips_approved,
         coalesce(c.needs_editing, 0)::int as clips_needs_editing,
         coalesce(c.rejected, 0)::int      as clips_rejected,
         10                                as slots_target,
         coalesce(j.active, 0)::int        as active_jobs,
         coalesce(j.failed, 0)::int        as failed_jobs,
         coalesce(k.llm_calls, 0)::int     as llm_calls,
         coalesce(k.cost_usd, 0)::numeric(12,6) as cost_usd,
         h.created_at, h.updated_at,
         h.owner_id
    from public.hotels h
    left join (
      select hotel_id,
             count(*) as total,
             count(*) filter (where qc_status = 'pending') as pending,
             count(*) filter (where qc_status = 'approved') as approved,
             count(*) filter (where qc_status = 'needs_editing') as needs_editing,
             count(*) filter (where qc_status = 'rejected') as rejected
        from public.clips_current group by hotel_id) c on c.hotel_id = h.id
    left join (
      select hotel_id,
             count(*) filter (where status in ('queued','running')) as active,
             count(*) filter (where status = 'failed') as failed
        from public.jobs where hotel_id is not null group by hotel_id) j on j.hotel_id = h.id
    left join public.hotel_costs k on k.hotel_id = h.id;

-- LLM cost per user per UTC day.
create view public.user_costs with (security_invoker = true) as
  select user_id,
         (created_at at time zone 'UTC')::date as day,
         count(*)::int as llm_calls,
         coalesce(round(sum(coalesce((data->>'costUsd')::numeric, 0)), 6), 0)::numeric(12,6) as cost_usd
    from public.events
   where kind = 'llm_call'
   group by user_id, (created_at at time zone 'UTC')::date;

revoke all on public.hotel_summary, public.hotel_costs, public.user_costs, public.clips_current from public, anon;
grant select on public.hotel_summary, public.hotel_costs, public.user_costs, public.clips_current to authenticated, service_role;

-- realtime: workers status for the Settings / Team screens.
alter publication supabase_realtime add table public.workers;

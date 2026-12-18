-- P1.1 core schema. Enums are text + CHECK constraints, mirrored 1:1 by zod in packages/shared/src/schemas/enums.ts.
-- Category values are the slugs from packages/shared/src/rules.ts (Views, Unique, Rooms, FnB, Surroundings, Amenities).

create extension if not exists pgcrypto with schema extensions;

create or replace function public.set_updated_at() returns trigger
language plpgsql set search_path = public as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- hotels ------------------------------------------------------------------
create table public.hotels (
  id               uuid primary key default gen_random_uuid(),
  portal_id        text not null unique,            -- Client Portal hotel id, e.g. H007 (used in file names)
  name             text not null,
  city             text,
  country          text,
  ig_hint          text,                             -- optional handle/URL hint from import
  ig_handle        text,
  ig_account_type  text check (ig_account_type in ('hotel','chain','none')),
  coverage         numeric(4,3) check (coverage between 0 and 1),  -- filled quota slots / 10 after scout
  verdict          text check (verdict in ('go','skip','not_found')),
  status           text not null default 'new' check (status in
                     ('new','finding','listing','scouting','sourcing','reviewing','exported','skipped','not_found')),
  notes            text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index hotels_status_idx on public.hotels (status);
create trigger hotels_updated_at before update on public.hotels
  for each row execute function public.set_updated_at();

-- reels -------------------------------------------------------------------
create table public.reels (
  id              uuid primary key default gen_random_uuid(),
  hotel_id        uuid not null references public.hotels(id) on delete cascade,
  ig_code         text not null,                    -- shortcode, e.g. C1a2B3c4D5e
  ig_url          text not null,
  cover_url       text,                             -- remote cover URL from listing
  cover_path      text,                             -- object path in bucket `frames`
  caption         text,
  duration_s      numeric(7,2),
  taken_at        timestamptz,
  width           int,
  height          int,
  scout_category  text check (scout_category in ('Views','Unique','Rooms','FnB','Surroundings','Amenities')),
  scout_rejects   text[] not null default '{}',
  scout_score     numeric(4,3) check (scout_score between 0 and 1),
  scouted_at      timestamptz,
  picked          boolean not null default false,
  pick_rank       int,                              -- 1 = best candidate within its category
  raw_path        text,                             -- object path in bucket `raw`
  downloaded_at   timestamptz,
  discarded       boolean not null default false,   -- inspector keep=false or QC reject: never pick again
  discard_reason  text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (hotel_id, ig_code)
);
create index reels_hotel_idx on public.reels (hotel_id, scout_category, pick_rank);
create trigger reels_updated_at before update on public.reels
  for each row execute function public.set_updated_at();

-- clips -------------------------------------------------------------------
create table public.clips (
  id            uuid primary key default gen_random_uuid(),
  hotel_id      uuid not null references public.hotels(id) on delete cascade,
  reel_id       uuid not null references public.reels(id) on delete cascade,
  category      text not null check (category in ('Views','Unique','Rooms','FnB','Surroundings','Amenities')),
  slot          int not null check (slot >= 1),     -- N in {HotelID}_{Category}_{N}.mp4
  version       int not null default 1 check (version >= 1),  -- +1 per revise or replacement in the same slot
  cuts          jsonb not null default '[]',        -- keep segments [{start,end}] seconds, max 2
  issues        text[] not null default '{}',       -- inspector issues
  storage_path  text,                               -- object path in bucket `clips`
  drive_url     text,                               -- set by exporter
  duration_s    numeric(7,2),
  size_bytes    bigint,
  width         int,
  height        int,
  crf           int,
  qc_status     text not null default 'pending' check (qc_status in ('pending','approved','needs_editing','rejected')),
  rating        int check (rating between 1 and 5),
  remark        text,
  reviewed_at   timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (hotel_id, category, slot, version)
);
create index clips_hotel_idx on public.clips (hotel_id);
create index clips_qc_idx on public.clips (qc_status, created_at);
create trigger clips_updated_at before update on public.clips
  for each row execute function public.set_updated_at();

-- Latest version per slot (what the dashboard shows and the exporter uses).
create view public.clips_current with (security_invoker = true) as
  select distinct on (hotel_id, category, slot) *
  from public.clips
  order by hotel_id, category, slot, version desc;

-- jobs --------------------------------------------------------------------
create table public.jobs (
  id            uuid primary key default gen_random_uuid(),
  type          text not null check (type in
                  ('find_account','list_reels','scout_reels','download_reel','inspect_and_cut','revise_clip','export_hotel')),
  runner        text not null check (runner in ('local','cloud')),
  payload       jsonb not null default '{}',
  hotel_id      uuid references public.hotels(id) on delete cascade,  -- copied from payload.hotelId by enqueue_job
  status        text not null default 'queued' check (status in ('queued','running','done','failed')),
  attempts      int not null default 0,
  max_attempts  int not null default 3,
  not_before    timestamptz not null default now(),
  locked_by     text,
  error         text,
  dedupe_key    text unique,
  created_at    timestamptz not null default now(),
  started_at    timestamptz,
  finished_at   timestamptz,
  updated_at    timestamptz not null default now()
);
create index jobs_claim_idx on public.jobs (runner, not_before, created_at) where status = 'queued';
create index jobs_running_idx on public.jobs (started_at) where status = 'running';
create index jobs_hotel_idx on public.jobs (hotel_id);
create index jobs_status_idx on public.jobs (status, created_at desc);
create trigger jobs_updated_at before update on public.jobs
  for each row execute function public.set_updated_at();

-- runners -----------------------------------------------------------------
create table public.runners (
  id              text primary key,                 -- e.g. "ig-runner-mac", "worker-1"
  kind            text not null check (kind in ('local','cloud')),
  status          text not null default 'online' check (status in ('online','paused','offline')),
  paused_until    timestamptz,
  pause_reason    text,
  last_seen       timestamptz not null default now(),
  requests_today  int not null default 0,
  budget_date     date not null default current_date,
  created_at      timestamptz not null default now()
);

-- events ------------------------------------------------------------------
create table public.events (
  id          bigint generated always as identity primary key,
  entity      text not null,                        -- hotel|reel|clip|job|runner
  entity_id   text not null,
  hotel_id    uuid references public.hotels(id) on delete cascade,  -- denormalised for cost-per-hotel queries
  kind        text not null,                        -- job_started|job_done|job_failed|job_retry|llm_call|qc_action|...
  data        jsonb not null default '{}',
  created_at  timestamptz not null default now()
);
create index events_entity_idx on public.events (entity, entity_id, created_at desc);
create index events_hotel_kind_idx on public.events (hotel_id, kind);
create index events_kind_idx on public.events (kind, created_at desc);

-- RLS: single admin role for MVP. authenticated = full access; anon = nothing; service_role bypasses RLS.
alter table public.hotels  enable row level security;
alter table public.reels   enable row level security;
alter table public.clips   enable row level security;
alter table public.jobs    enable row level security;
alter table public.runners enable row level security;
alter table public.events  enable row level security;

create policy admin_all on public.hotels  for all to authenticated using (true) with check (true);
create policy admin_all on public.reels   for all to authenticated using (true) with check (true);
create policy admin_all on public.clips   for all to authenticated using (true) with check (true);
create policy admin_all on public.jobs    for all to authenticated using (true) with check (true);
create policy admin_all on public.runners for all to authenticated using (true) with check (true);
create policy admin_all on public.events  for all to authenticated using (true) with check (true);

-- Web SEC-FIX (docs/web/reviews/wave1-review.md): C1, H1, M1 and the DB-side lows (L1-L6).
--
-- C1: the transaction-scoped hsa.trusted flag (web_trust / require_admin_or_trusted) is gone. Shared logic lives
--     in internal functions (_enqueue_job_core, _retry_job_core, _replace_clip_reel_core, _web_replace_clip_reel_core)
--     that nobody but their owner (postgres) can execute; they are only reached from security definer functions
--     that did their own checks. MVP entry points granted to authenticated (enqueue_job, retry_job,
--     apply_qc_action) are strictly admin for signed-in users; the other MVP job functions are service_role only.
--     pg_graphql is disabled (nothing uses it; it allowed chaining several RPCs in one transaction).
-- H1: jobs dedupe is unique per (hotel_id, dedupe_key); web_enqueue_job checks payload clipId/reelId belong to
--     payload.hotelId.
-- M1: storage reads need an active team member; first-admin bootstrap only when no profile exists at all.
-- L1 app_secrets: admin + sourcer only. L2 workers: budget / pause columns only via RPCs. L3 events: clients may
--     insert only client kinds. L4 web_replace_clip_reel checks the clip state. L5 web_requeue_stale clamps the
--     timeout to >= 1 minute. L6 server IG pause also covers find_account.

-- guard -------------------------------------------------------------------------------------------------------
-- Signed-in users (and anon) must be admin. service_role and direct DB sessions without JWT claims pass.
create or replace function public._require_admin_caller() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' and auth.role() is not null and not public.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
end $$;

-- H1: dedupe per hotel -------------------------------------------------------------------------------------------
alter table public.jobs drop constraint jobs_dedupe_key_key;
create unique index jobs_hotel_dedupe_key on public.jobs (hotel_id, dedupe_key) nulls not distinct
  where dedupe_key is not null;

-- internal cores (no checks; never granted) -----------------------------------------------------------------------
create or replace function public._enqueue_job_core(
  p_type text, p_runner text, p_payload jsonb, p_dedupe_key text default null,
  p_not_before timestamptz default null, p_max_attempts int default 3)
returns public.jobs language plpgsql security definer set search_path = public as $$
declare v public.jobs; v_hotel uuid := nullif(p_payload->>'hotelId', '')::uuid;
begin
  insert into public.jobs (type, runner, payload, hotel_id, dedupe_key, not_before, max_attempts)
  values (p_type, p_runner, coalesce(p_payload, '{}'), v_hotel, p_dedupe_key,
          coalesce(p_not_before, now()), coalesce(p_max_attempts, 3))
  on conflict (hotel_id, dedupe_key) where dedupe_key is not null do nothing
  returning * into v;
  if v.id is null then
    select * into v from public.jobs where hotel_id is not distinct from v_hotel and dedupe_key = p_dedupe_key;
  else
    perform public.log_job_event(v, 'job_enqueued');
  end if;
  return v;
end $$;

create or replace function public._retry_job_core(p_id uuid)
returns public.jobs language plpgsql security definer set search_path = public as $$
declare v public.jobs;
begin
  update public.jobs
     set status = 'queued', attempts = 0, not_before = now(), locked_by = null,
         error = null, started_at = null, finished_at = null
   where id = p_id and status in ('failed','done') returning * into v;
  if v.id is null then raise exception 'job % not found or not retryable', p_id using errcode = 'P0002'; end if;
  perform public.log_job_event(v, 'job_retry', jsonb_build_object('manual', true));
  return v;
end $$;

-- MVP replace (next reel "raw available" = raw_path in storage).
create or replace function public._replace_clip_reel_core(p_clip_id uuid, p_reason text)
returns uuid language plpgsql security definer set search_path = public as $$
declare c public.clips; nxt public.reels; j public.jobs; export_id uuid;
begin
  select * into c from public.clips where id = p_clip_id for update;
  if c.id is null then raise exception 'clip % not found', p_clip_id using errcode = 'P0002'; end if;
  update public.clips set qc_status = 'rejected', reviewed_at = coalesce(reviewed_at, now())
   where id = c.id and qc_status in ('pending','needs_editing');
  update public.reels set discarded = true, discard_reason = coalesce(p_reason, 'qc_reject') where id = c.reel_id;
  select * into nxt from public.reels
   where hotel_id = c.hotel_id and scout_category = c.category and not picked and not discarded and id <> c.reel_id
   order by pick_rank nulls last, scout_score desc nulls last, created_at
   limit 1 for update skip locked;
  if nxt.id is null then
    insert into public.events (entity, entity_id, hotel_id, kind, data)
    values ('clip', c.id::text, c.hotel_id, 'slot_unfilled',
            jsonb_build_object('category', c.category, 'slot', c.slot, 'version', c.version, 'reason', p_reason));
    export_id := public.check_hotel_complete(c.hotel_id);
    return export_id;
  end if;
  update public.reels set picked = true where id = nxt.id;
  if nxt.raw_path is not null then
    j := public._enqueue_job_core('inspect_and_cut', 'cloud',
          jsonb_build_object('hotelId', c.hotel_id, 'reelId', nxt.id, 'category', c.category, 'slot', c.slot, 'version', c.version + 1),
          'inspect_and_cut:' || nxt.id || ':' || c.slot || ':' || (c.version + 1));
  else
    j := public._enqueue_job_core('download_reel', 'local',
          jsonb_build_object('hotelId', c.hotel_id, 'reelId', nxt.id, 'igCode', nxt.ig_code, 'category', c.category,
                             'slot', c.slot, 'version', c.version + 1),
          'download_reel:' || nxt.id);
  end if;
  insert into public.events (entity, entity_id, hotel_id, kind, data)
  values ('clip', c.id::text, c.hotel_id, 'reel_replaced',
          jsonb_build_object('category', c.category, 'slot', c.slot, 'fromReel', c.reel_id, 'toReel', nxt.id, 'jobId', j.id, 'reason', p_reason));
  return j.id;
end $$;

-- Web replace (next reel "raw available" = raw_local on the owner's disk).
create or replace function public._web_replace_clip_reel_core(p_clip_id uuid, p_reason text)
returns uuid language plpgsql security definer set search_path = public as $$
declare c public.clips; nxt public.reels; j public.jobs; export_id uuid;
begin
  select * into c from public.clips where id = p_clip_id for update;
  if c.id is null then raise exception 'clip % not found', p_clip_id using errcode = 'P0002'; end if;
  update public.clips set qc_status = 'rejected', reviewed_at = coalesce(reviewed_at, now())
   where id = c.id and qc_status in ('pending','needs_editing');
  update public.reels set discarded = true, discard_reason = coalesce(p_reason, 'qc_reject') where id = c.reel_id;
  select * into nxt from public.reels
   where hotel_id = c.hotel_id and scout_category = c.category and not picked and not discarded and id <> c.reel_id
   order by pick_rank nulls last, scout_score desc nulls last, created_at
   limit 1 for update skip locked;
  if nxt.id is null then
    insert into public.events (entity, entity_id, hotel_id, kind, data)
    values ('clip', c.id::text, c.hotel_id, 'slot_unfilled',
            jsonb_build_object('category', c.category, 'slot', c.slot, 'version', c.version, 'reason', p_reason));
    export_id := public.check_hotel_complete(c.hotel_id);
    return export_id;
  end if;
  update public.reels set picked = true where id = nxt.id;
  if nxt.raw_local then
    j := public._enqueue_job_core('inspect_and_cut', 'cloud',
          jsonb_build_object('hotelId', c.hotel_id, 'reelId', nxt.id, 'category', c.category, 'slot', c.slot, 'version', c.version + 1),
          'inspect_and_cut:' || nxt.id || ':' || c.slot || ':' || (c.version + 1));
  else
    j := public._enqueue_job_core('download_reel', 'local',
          jsonb_build_object('hotelId', c.hotel_id, 'reelId', nxt.id, 'igCode', nxt.ig_code, 'category', c.category,
                             'slot', c.slot, 'version', c.version + 1),
          'download_reel:' || nxt.id);
  end if;
  insert into public.events (entity, entity_id, hotel_id, kind, data)
  values ('clip', c.id::text, c.hotel_id, 'reel_replaced',
          jsonb_build_object('category', c.category, 'slot', c.slot, 'fromReel', c.reel_id, 'toReel', nxt.id, 'jobId', j.id, 'reason', p_reason));
  return j.id;
end $$;

-- check_hotel_complete: same body as 000006, enqueues via the core (it is reached from web_complete_job /
-- web_fail_job / web QC for non-admin owners). Not executable by authenticated.
create or replace function public.check_hotel_complete(p_hotel_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare h public.hotels; n_approved int; v public.jobs;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_hotel_id::text, 0));
  select * into h from public.hotels where id = p_hotel_id;
  if h.id is null then raise exception 'hotel % not found', p_hotel_id using errcode = 'P0002'; end if;
  if h.status not in ('sourcing','reviewing','exporting') then return null; end if;
  if exists (select 1 from public.clips_current where hotel_id = p_hotel_id and qc_status = 'pending') then
    if h.status = 'sourcing' then
      update public.hotels set status = 'reviewing' where id = p_hotel_id;
      perform public.log_hotel_status(p_hotel_id, h.status, 'reviewing', 'clips_pending');
    end if;
    return null;
  end if;
  if exists (select 1 from public.clips_current where hotel_id = p_hotel_id and qc_status = 'needs_editing') then
    return null;
  end if;
  if exists (select 1 from public.jobs where hotel_id = p_hotel_id and status in ('queued','running')
             and type in ('find_account','list_reels','scout_reels','download_reel','inspect_and_cut','revise_clip')) then
    return null;
  end if;
  select count(*) into n_approved from public.clips_current where hotel_id = p_hotel_id and qc_status = 'approved';
  if n_approved = 0 then
    if h.status <> 'exporting' then
      update public.hotels set status = 'no_usable_clips' where id = p_hotel_id;
      perform public.log_hotel_status(p_hotel_id, h.status, 'no_usable_clips', 'no_approved_clips');
    end if;
    return null;
  end if;
  v := public._enqueue_job_core('export_hotel', 'cloud',
         jsonb_build_object('hotelId', p_hotel_id, 'portalId', h.portal_id),
         'export:' || p_hotel_id || ':' || n_approved);
  if h.status <> 'exporting' then
    update public.hotels set status = 'exporting' where id = p_hotel_id;
    perform public.log_hotel_status(p_hotel_id, h.status, 'exporting', 'export_enqueued');
  end if;
  return v.id;
end $$;

-- MVP entry points: admin (signed in) or service_role --------------------------------------------------------------
create or replace function public.enqueue_job(
  p_type text, p_runner text, p_payload jsonb, p_dedupe_key text default null,
  p_not_before timestamptz default null, p_max_attempts int default 3)
returns public.jobs language plpgsql security definer set search_path = public as $$
begin
  perform public._require_admin_caller();
  return public._enqueue_job_core(p_type, p_runner, p_payload, p_dedupe_key, p_not_before, p_max_attempts);
end $$;

create or replace function public.retry_job(p_id uuid)
returns public.jobs language plpgsql security definer set search_path = public as $$
begin
  perform public._require_admin_caller();
  return public._retry_job_core(p_id);
end $$;

create or replace function public.replace_clip_reel(p_clip_id uuid, p_reason text default 'qc_reject')
returns uuid language plpgsql security definer set search_path = public as $$
begin
  perform public._require_admin_caller();
  return public._replace_clip_reel_core(p_clip_id, p_reason);
end $$;

create or replace function public.apply_qc_action(
  p_clip_id uuid, p_action text, p_rating int default null, p_remark text default null, p_user text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.clips; target text; maxv int; job_id uuid := null; j public.jobs; v_user text;
begin
  perform public._require_admin_caller();
  v_user := coalesce(auth.uid()::text, case when auth.role() = 'service_role' then p_user end);
  target := case p_action when 'approve' then 'approved' when 'needs_editing' then 'needs_editing' when 'reject' then 'rejected' end;
  if target is null then raise exception 'invalid action %', p_action using errcode = '22023'; end if;
  select * into c from public.clips where id = p_clip_id for update;
  if c.id is null then raise exception 'clip % not found', p_clip_id using errcode = 'P0002'; end if;
  if c.qc_status = target then
    return jsonb_build_object('clip', to_jsonb(c), 'enqueued_job_id', null);
  end if;
  select max(version) into maxv from public.clips where hotel_id = c.hotel_id and category = c.category and slot = c.slot;
  if c.version <> maxv then raise exception 'clip % is not the current version', p_clip_id using errcode = 'HS409'; end if;
  if c.qc_status <> 'pending' then
    raise exception 'clip % already %', p_clip_id, c.qc_status using errcode = 'HS409';
  end if;
  if c.storage_path is null then raise exception 'clip % has no file yet', p_clip_id using errcode = 'HS409'; end if;

  update public.clips set qc_status = target, rating = p_rating, remark = p_remark, reviewed_at = now()
   where id = c.id returning * into c;
  insert into public.events (entity, entity_id, hotel_id, kind, data)
  values ('clip', c.id::text, c.hotel_id, 'qc_action',
          jsonb_build_object('action', p_action, 'rating', p_rating, 'remark', p_remark, 'version', c.version, 'user', v_user));

  if p_action = 'approve' then
    job_id := public.check_hotel_complete(c.hotel_id);
  elsif p_action = 'needs_editing' then
    j := public._enqueue_job_core('revise_clip', 'cloud',
           jsonb_build_object('hotelId', c.hotel_id, 'clipId', c.id, 'remark', coalesce(nullif(p_remark, ''), 'needs editing')),
           'revise_clip:' || c.id);
    job_id := j.id;
  else
    job_id := public._replace_clip_reel_core(c.id, 'qc_reject');
  end if;
  select * into c from public.clips where id = c.id;
  return jsonb_build_object('clip', to_jsonb(c), 'enqueued_job_id', job_id);
end $$;

-- web_* wrappers without the trust flag -----------------------------------------------------------------------------
create or replace function public.web_import_hotels(p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare uid uuid; r jsonb; h public.hotels; ins int := 0; skip int := 0; ids uuid[] := '{}'; skipped text[] := '{}';
        v_portal text; v_name text;
begin
  uid := public.web_require_member();
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'p_rows must be a json array' using errcode = '22023';
  end if;
  if jsonb_array_length(p_rows) > 2000 then
    raise exception 'too many rows (max 2000)' using errcode = '22023';
  end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    v_portal := nullif(btrim(r->>'portalId'), '');
    v_name := nullif(btrim(r->>'name'), '');
    if v_portal is null or v_name is null then
      raise exception 'row needs portalId and name: %', r using errcode = '22023';
    end if;
    h := null;
    insert into public.hotels (portal_id, name, city, country, ig_hint, owner_id, status)
    values (v_portal, v_name, nullif(btrim(r->>'city'), ''), nullif(btrim(r->>'country'), ''),
            nullif(btrim(r->>'igHint'), ''), uid, 'finding')
    on conflict (portal_id) do nothing
    returning * into h;
    if h.id is null then
      skip := skip + 1; skipped := skipped || v_portal;
    else
      ins := ins + 1; ids := ids || h.id;
      perform public._enqueue_job_core('find_account', 'cloud', jsonb_build_object('hotelId', h.id), 'find_account:' || h.id);
    end if;
  end loop;
  insert into public.events (entity, entity_id, kind, data)
  values ('hotel', 'import', 'import', jsonb_build_object('inserted', ins, 'skipped', skip, 'source', 'web'));
  return jsonb_build_object('inserted', ins, 'skipped', skip, 'hotelIds', to_jsonb(ids), 'skippedPortalIds', to_jsonb(skipped));
end $$;

-- H1: dedupe is per hotel (index above); payload clipId / reelId must belong to payload.hotelId.
create or replace function public.web_enqueue_job(p_type text, p_payload jsonb, p_dedupe_key text default null,
                                                  p_not_before timestamptz default null)
returns public.jobs language plpgsql security definer set search_path = public as $$
declare v_hotel uuid; v_clip uuid; v_reel uuid;
begin
  perform public.web_require_member();
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'payload must be a json object' using errcode = '22023';
  end if;
  v_hotel := nullif(p_payload->>'hotelId', '')::uuid;
  if v_hotel is null then raise exception 'payload.hotelId required' using errcode = '22023'; end if;
  if not exists (select 1 from public.hotels where id = v_hotel) then
    raise exception 'hotel % not found', v_hotel using errcode = 'P0002';
  end if;
  if not public.owns_hotel(v_hotel) then
    raise exception 'not the owner of hotel %', v_hotel using errcode = '42501';
  end if;
  v_clip := nullif(p_payload->>'clipId', '')::uuid;
  if v_clip is not null and not exists (select 1 from public.clips where id = v_clip and hotel_id = v_hotel) then
    raise exception 'payload.clipId % is not a clip of hotel %', v_clip, v_hotel using errcode = '42501';
  end if;
  v_reel := nullif(p_payload->>'reelId', '')::uuid;
  if v_reel is not null and not exists (select 1 from public.reels where id = v_reel and hotel_id = v_hotel) then
    raise exception 'payload.reelId % is not a reel of hotel %', v_reel, v_hotel using errcode = '42501';
  end if;
  return public._enqueue_job_core(p_type, public.job_runner_for(p_type), p_payload, p_dedupe_key, p_not_before);
end $$;

-- L6: IG pause also holds back find_account.
create or replace function public.web_claim_job(p_worker uuid, p_types text[])
returns setof public.jobs language plpgsql security definer set search_path = public as $$
declare uid uuid; v public.jobs; paused boolean;
begin
  uid := public.web_require_member();
  perform public.web_require_worker(p_worker);
  update public.workers set last_seen = now() where id = p_worker;
  paused := exists (select 1 from public.workers where user_id = uid and ig_paused_until > now());
  update public.jobs j
     set status = 'running', locked_by = p_worker::text, started_at = now(), heartbeat_at = now(),
         finished_at = null, attempts = j.attempts + 1
   where j.id = (
     select q.id from public.jobs q
       join public.hotels h on h.id = q.hotel_id
      where q.status = 'queued' and q.not_before <= now()
        and q.type = any(p_types)
        and h.owner_id = uid
        and not (paused and q.type in ('find_account','list_reels','download_reel'))
      order by q.not_before, q.created_at
      limit 1
      for update of q skip locked)
  returning j.* into v;
  if v.id is not null then
    perform public.log_job_event(v, 'job_started', jsonb_build_object('worker', p_worker::text, 'userId', uid));
    return next v;
  end if;
  return;
end $$;

create or replace function public.web_complete_job(p_id uuid, p_worker uuid)
returns setof public.jobs language plpgsql security definer set search_path = public as $$
begin
  perform public.web_require_job_access(p_id, p_worker);
  update public.workers set last_seen = now() where id = p_worker;
  return query select * from public.complete_job(p_id, p_worker::text);
end $$;

create or replace function public.web_fail_job(p_id uuid, p_worker uuid, p_error text,
                                               p_retry_delay_seconds int default 30, p_retry boolean default true,
                                               p_permanent boolean default false, p_keep_attempt boolean default false)
returns setof public.jobs language plpgsql security definer set search_path = public as $$
begin
  perform public.web_require_job_access(p_id, p_worker);
  update public.workers set last_seen = now() where id = p_worker;
  return query select * from public.fail_job(p_id, p_worker::text, p_error, p_retry_delay_seconds,
                                             coalesce(p_retry, true) and not coalesce(p_permanent, false),
                                             coalesce(p_keep_attempt, false) and not coalesce(p_permanent, false));
end $$;

create or replace function public.web_retry_job(p_id uuid)
returns public.jobs language plpgsql security definer set search_path = public as $$
declare v_hotel uuid;
begin
  perform public.web_require_member();
  select hotel_id into v_hotel from public.jobs where id = p_id;
  if not found then raise exception 'job % not found', p_id using errcode = 'P0002'; end if;
  if v_hotel is null or not public.owns_hotel(v_hotel) then
    raise exception 'not the owner of job %', p_id using errcode = '42501';
  end if;
  return public._retry_job_core(p_id);
end $$;

-- L5: timeout clamped to >= 1 minute.
create or replace function public.web_requeue_stale(p_timeout interval default interval '2 minutes')
returns int language plpgsql security definer set search_path = public as $$
declare uid uuid; r public.jobs; n int := 0; v_timeout interval;
begin
  uid := public.web_require_member();
  v_timeout := greatest(coalesce(p_timeout, interval '2 minutes'), interval '1 minute');
  for r in
    update public.jobs j
       set status = case when attempts < max_attempts then 'queued' else 'failed' end,
           locked_by = null,
           not_before = now(),
           finished_at = case when attempts < max_attempts then null else now() end,
           error = case when attempts < max_attempts then 'requeued: stale lock' else 'failed: stale lock, attempts exhausted' end
     where j.status = 'running' and coalesce(j.heartbeat_at, j.started_at) < now() - v_timeout
       and j.hotel_id in (select id from public.hotels where owner_id = uid)
    returning j.*
  loop
    perform public.log_job_event(r, case when r.status = 'failed' then 'job_failed' else 'job_retry' end,
                                 jsonb_build_object('stale', true));
    n := n + 1;
  end loop;
  return n;
end $$;

-- L4: only a current-version clip in pending / needs_editing is replaced; otherwise a no-op (returns null), so a
-- retried pipeline step does not create a second replacement.
create or replace function public.web_replace_clip_reel(p_clip_id uuid, p_reason text default 'qc_reject')
returns uuid language plpgsql security definer set search_path = public as $$
declare c public.clips; maxv int;
begin
  perform public.web_require_member();
  select * into c from public.clips where id = p_clip_id for update;
  if c.id is null then raise exception 'clip % not found', p_clip_id using errcode = 'P0002'; end if;
  if not public.owns_hotel(c.hotel_id) then
    raise exception 'not the owner of clip %', p_clip_id using errcode = '42501';
  end if;
  select max(version) into maxv from public.clips where hotel_id = c.hotel_id and category = c.category and slot = c.slot;
  if c.version <> maxv or c.qc_status not in ('pending','needs_editing') then
    return null;
  end if;
  return public._web_replace_clip_reel_core(p_clip_id, p_reason);
end $$;

create or replace function public.web_apply_qc_action(p_clip_id uuid, p_action text, p_rating int default null,
                                                      p_remark text default null, p_reject_code text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare uid uuid; c public.clips; target text; maxv int; job_id uuid := null; j public.jobs;
begin
  uid := public.web_require_member();
  target := case p_action when 'approve' then 'approved' when 'needs_editing' then 'needs_editing' when 'reject' then 'rejected' end;
  if target is null then raise exception 'invalid action %', p_action using errcode = '22023'; end if;
  select * into c from public.clips where id = p_clip_id for update;
  if c.id is null then raise exception 'clip % not found', p_clip_id using errcode = 'P0002'; end if;
  if not public.owns_hotel(c.hotel_id) then
    raise exception 'only the hotel owner or an admin can QC clip %', p_clip_id using errcode = '42501';
  end if;
  if c.qc_status = target then
    return jsonb_build_object('clip', to_jsonb(c), 'enqueued_job_id', null);
  end if;
  select max(version) into maxv from public.clips where hotel_id = c.hotel_id and category = c.category and slot = c.slot;
  if c.version <> maxv then raise exception 'clip % is not the current version', p_clip_id using errcode = 'HS409'; end if;
  if c.qc_status <> 'pending' then
    raise exception 'clip % already %', p_clip_id, c.qc_status using errcode = 'HS409';
  end if;
  if c.local_name is null and c.storage_path is null then
    raise exception 'clip % has no file yet', p_clip_id using errcode = 'HS409';
  end if;

  update public.clips
     set qc_status = target, rating = p_rating, remark = p_remark, reviewed_at = now(),
         reject_code = case when p_action = 'reject' then p_reject_code else null end
   where id = c.id returning * into c;
  insert into public.events (entity, entity_id, hotel_id, kind, data)
  values ('clip', c.id::text, c.hotel_id, 'qc_action',
          jsonb_build_object('action', p_action, 'rating', p_rating, 'remark', p_remark, 'rejectCode', p_reject_code,
                             'version', c.version, 'user', uid::text));

  if p_action = 'approve' then
    job_id := public.check_hotel_complete(c.hotel_id);
  elsif p_action = 'needs_editing' then
    j := public._enqueue_job_core('revise_clip', 'cloud',
           jsonb_build_object('hotelId', c.hotel_id, 'clipId', c.id, 'remark', coalesce(nullif(p_remark, ''), 'needs editing')),
           'revise_clip:' || c.id);
    job_id := j.id;
  else
    job_id := public._web_replace_clip_reel_core(c.id, coalesce('qc_reject:' || nullif(p_reject_code, ''), 'qc_reject'));
  end if;
  select * into c from public.clips where id = c.id;
  return jsonb_build_object('clip', to_jsonb(c), 'enqueued_job_id', job_id);
end $$;

-- The trust mechanism is gone (all callers replaced above).
drop function public.require_admin_or_trusted();
drop function public.web_trust();

-- grants -------------------------------------------------------------------------------------------------------------
revoke all on function public._require_admin_caller() from public, anon, authenticated, service_role;
revoke all on function public._enqueue_job_core(text, text, jsonb, text, timestamptz, int) from public, anon, authenticated, service_role;
revoke all on function public._retry_job_core(uuid) from public, anon, authenticated, service_role;
revoke all on function public._replace_clip_reel_core(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public._web_replace_clip_reel_core(uuid, text) from public, anon, authenticated, service_role;

-- MVP job functions: service_role only (re-asserted). enqueue_job / retry_job / apply_qc_action stay granted to
-- authenticated for the MVP dashboard (admin session) and are admin-only inside.
revoke all on function public.claim_job(text, text, uuid[]) from public, anon, authenticated;
revoke all on function public.complete_job(uuid, text) from public, anon, authenticated;
revoke all on function public.fail_job(uuid, text, text, int, boolean, boolean) from public, anon, authenticated;
revoke all on function public.touch_job(uuid, text) from public, anon, authenticated;
revoke all on function public.requeue_stale_jobs(interval) from public, anon, authenticated;
revoke all on function public.pause_runner_jobs(text, timestamptz) from public, anon, authenticated;
revoke all on function public.check_hotel_complete(uuid) from public, anon, authenticated;
revoke all on function public.replace_clip_reel(uuid, text) from public, anon, authenticated;
grant execute on function public.claim_job(text, text, uuid[]) to service_role;
grant execute on function public.complete_job(uuid, text) to service_role;
grant execute on function public.fail_job(uuid, text, text, int, boolean, boolean) to service_role;
grant execute on function public.touch_job(uuid, text) to service_role;
grant execute on function public.requeue_stale_jobs(interval) to service_role;
grant execute on function public.pause_runner_jobs(text, timestamptz) to service_role;
grant execute on function public.check_hotel_complete(uuid) to service_role;
grant execute on function public.replace_clip_reel(uuid, text) to service_role;
revoke all on function public.enqueue_job(text, text, jsonb, text, timestamptz, int) from public, anon;
revoke all on function public.retry_job(uuid) from public, anon;
revoke all on function public.apply_qc_action(uuid, text, int, text, text) from public, anon;
grant execute on function public.enqueue_job(text, text, jsonb, text, timestamptz, int) to authenticated, service_role;
grant execute on function public.retry_job(uuid) to authenticated, service_role;
grant execute on function public.apply_qc_action(uuid, text, int, text, text) to authenticated, service_role;

-- C1 (2): GraphQL off. Several mutation fields in one GraphQL request share one transaction; nothing in this repo
-- uses GraphQL. Dropping the extension is the fix: Supabase's drop event trigger installs a placeholder
-- graphql_public.graphql that only returns "pg_graphql extension is not enabled". The revokes below are best effort
-- (grants made by supabase_admin cannot be revoked by postgres; Postgres warns and keeps them).
drop extension if exists pg_graphql;
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'graphql_public') then
    execute 'revoke usage on schema graphql_public from anon, authenticated';
    execute 'revoke all on all functions in schema graphql_public from public, anon, authenticated';
  end if;
  if exists (select 1 from pg_namespace where nspname = 'graphql') then
    execute 'revoke usage on schema graphql from anon, authenticated';
  end if;
end $$;

-- M1: storage reads need an active team member ------------------------------------------------------------------------
drop policy if exists "hsa authenticated read" on storage.objects;
create policy "hsa team read" on storage.objects
  for select to authenticated using (bucket_id in ('raw', 'clips', 'frames') and public.is_team_member());

-- M1: bootstrap admin only for the very first profile (demoting the only admin no longer promotes the next invitee).
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare first_user boolean;
begin
  first_user := not exists (select 1 from public.profiles);
  insert into public.profiles (user_id, display_name, role, active)
  values (new.id, coalesce(nullif(new.raw_user_meta_data->>'display_name', ''), split_part(new.email, '@', 1)),
          case when first_user then 'admin' else 'sourcer' end, first_user)
  on conflict (user_id) do nothing;
  return new;
end $$;
revoke all on function public.handle_new_user() from public, anon, authenticated;

-- L1: app_secrets readable by active admins and sourcers only (reviewers do not run the pipeline).
create or replace function public.has_pipeline_role() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where user_id = auth.uid() and active and role in ('admin','sourcer'));
$$;
revoke all on function public.has_pipeline_role() from public, anon;
grant execute on function public.has_pipeline_role() to authenticated, service_role;
drop policy team_select on public.app_secrets;
create policy pipeline_select on public.app_secrets for select to authenticated using (public.has_pipeline_role());

-- L2: workers budget / pause columns only through the RPCs (web_ig_take_budget, web_ig_pause, web_worker_heartbeat).
-- Column privileges apply to admins too (admins change daily_budget with the service role / SQL).
revoke insert, update on public.workers from authenticated;
grant insert (id, user_id, browser, ext_version, app_version, ig_status) on public.workers to authenticated;
grant update (browser, ext_version, app_version, ig_status, last_seen) on public.workers to authenticated;

-- L3: client event inserts: own user_id, kinds the browser pipeline / app write. client_log may have no hotel;
-- the rest need an owned hotel. Server kinds (job_*, qc_action, import, hotel_assigned, slot_unfilled,
-- reel_replaced, ig_paused, ...) are written by security definer RPCs only.
drop policy owner_insert on public.events;
create policy owner_insert on public.events for insert to authenticated
  with check (
    public.is_team_member() and user_id = auth.uid()
    and (
      (kind = 'client_log' and (hotel_id is null or public.owns_hotel(hotel_id)))
      or (kind in ('llm_call','hotel_status','clip_created','reels_listed','reel_downloaded','hotel_exported','export_done')
          and hotel_id is not null and public.owns_hotel(hotel_id))
    ));

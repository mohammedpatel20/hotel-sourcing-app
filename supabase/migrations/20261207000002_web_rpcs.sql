-- W1.2 browser app RPCs (web_*). All: security definer, search_path public, granted to authenticated only.
-- Ownership: hotels.owner_id = auth.uid() (active team member) or is_admin().
-- Errors: 42501 = not allowed (PostgREST 403), P0002 = not found, 22023 = bad argument, HS409 = conflict.
--
-- MVP RPCs still granted to authenticated (enqueue_job, retry_job, apply_qc_action) are now admin-only for
-- signed-in users, so a sourcer cannot bypass the ownership checks. The web_* wrappers mark the transaction
-- trusted (hsa.trusted, transaction-local) before calling them or functions that call them
-- (check_hotel_complete -> enqueue_job). service_role is unaffected.

create or replace function public.require_admin_or_trusted() returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.role() = 'authenticated'
     and coalesce(current_setting('hsa.trusted', true), '') <> 'on'
     and not public.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
end $$;

create or replace function public.web_trust() returns void
language sql security definer set search_path = public as $$
  select set_config('hsa.trusted', 'on', true);
$$;

-- Active team member required; returns auth.uid().
create or replace function public.web_require_member() returns uuid
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.is_team_member() then
    raise exception 'not an active team member' using errcode = '42501';
  end if;
  return auth.uid();
end $$;

create or replace function public.web_require_worker(p_worker uuid) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not exists (select 1 from public.workers where id = p_worker and user_id = auth.uid()) then
    raise exception 'worker % not registered for this user (call web_worker_heartbeat first)', p_worker using errcode = '42501';
  end if;
end $$;

-- MVP functions with the admin guard (bodies otherwise unchanged from 000002 / 000006) ---------------
create or replace function public.enqueue_job(
  p_type text, p_runner text, p_payload jsonb, p_dedupe_key text default null,
  p_not_before timestamptz default null, p_max_attempts int default 3)
returns public.jobs language plpgsql security definer set search_path = public as $$
declare v public.jobs;
begin
  perform public.require_admin_or_trusted();
  insert into public.jobs (type, runner, payload, hotel_id, dedupe_key, not_before, max_attempts)
  values (p_type, p_runner, coalesce(p_payload, '{}'),
          nullif(p_payload->>'hotelId', '')::uuid, p_dedupe_key,
          coalesce(p_not_before, now()), coalesce(p_max_attempts, 3))
  on conflict (dedupe_key) do nothing
  returning * into v;
  if v.id is null then
    select * into v from public.jobs where dedupe_key = p_dedupe_key;
  else
    perform public.log_job_event(v, 'job_enqueued');
  end if;
  return v;
end $$;

create or replace function public.retry_job(p_id uuid)
returns public.jobs language plpgsql security definer set search_path = public as $$
declare v public.jobs;
begin
  perform public.require_admin_or_trusted();
  update public.jobs
     set status = 'queued', attempts = 0, not_before = now(), locked_by = null,
         error = null, started_at = null, finished_at = null
   where id = p_id and status in ('failed','done') returning * into v;
  if v.id is null then raise exception 'job % not found or not retryable', p_id using errcode = 'P0002'; end if;
  perform public.log_job_event(v, 'job_retry', jsonb_build_object('manual', true));
  return v;
end $$;

create or replace function public.apply_qc_action(
  p_clip_id uuid, p_action text, p_rating int default null, p_remark text default null, p_user text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.clips; target text; maxv int; job_id uuid := null; j public.jobs; v_user text;
begin
  perform public.require_admin_or_trusted();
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
    j := public.enqueue_job('revise_clip', 'cloud',
           jsonb_build_object('hotelId', c.hotel_id, 'clipId', c.id, 'remark', coalesce(nullif(p_remark, ''), 'needs editing')),
           'revise_clip:' || c.id);
    job_id := j.id;
  else
    job_id := public.replace_clip_reel(c.id, 'qc_reject');
  end if;
  select * into c from public.clips where id = c.id;
  return jsonb_build_object('clip', to_jsonb(c), 'enqueued_job_id', job_id);
end $$;

-- Runner kind per job type (mirrors JOB_RUNNER in packages/shared/src/schemas/enums.ts; irrelevant for web claims).
create or replace function public.job_runner_for(p_type text) returns text
language sql immutable set search_path = public as $$
  select case p_type when 'list_reels' then 'local' when 'download_reel' then 'local' else 'cloud' end;
$$;

-- web_import_hotels --------------------------------------------------------------------------------
-- p_rows: [{portalId, name, city?, country?, igHint?}] (max 2000). Owner = caller. Existing portal_id -> skipped.
-- Each new hotel: status 'finding' + find_account job (dedupe find_account:{hotelId}).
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
  perform public.web_trust();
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
      perform public.enqueue_job('find_account', 'cloud', jsonb_build_object('hotelId', h.id), 'find_account:' || h.id);
    end if;
  end loop;
  insert into public.events (entity, entity_id, kind, data)
  values ('hotel', 'import', 'import', jsonb_build_object('inserted', ins, 'skipped', skip, 'source', 'web'));
  return jsonb_build_object('inserted', ins, 'skipped', skip, 'hotelIds', to_jsonb(ids), 'skippedPortalIds', to_jsonb(skipped));
end $$;

-- web_enqueue_job ------------------------------------------------------------------------------------
create or replace function public.web_enqueue_job(p_type text, p_payload jsonb, p_dedupe_key text default null,
                                                  p_not_before timestamptz default null)
returns public.jobs language plpgsql security definer set search_path = public as $$
declare v_hotel uuid;
begin
  perform public.web_require_member();
  v_hotel := nullif(p_payload->>'hotelId', '')::uuid;
  if v_hotel is null then raise exception 'payload.hotelId required' using errcode = '22023'; end if;
  if not exists (select 1 from public.hotels where id = v_hotel) then
    raise exception 'hotel % not found', v_hotel using errcode = 'P0002';
  end if;
  if not public.owns_hotel(v_hotel) then
    raise exception 'not the owner of hotel %', v_hotel using errcode = '42501';
  end if;
  perform public.web_trust();
  return public.enqueue_job(p_type, public.job_runner_for(p_type), p_payload, p_dedupe_key, p_not_before);
end $$;

-- web_claim_job ----------------------------------------------------------------------------------------
-- Oldest due queued job of the caller's own hotels with type in p_types. IG types are skipped while any of the
-- caller's workers has ig_paused_until > now(). 0 or 1 rows: .rpc('web_claim_job', ...).maybeSingle().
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
        and not (paused and q.type in ('list_reels','download_reel'))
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

-- Ownership for a job the caller's worker acts on.
create or replace function public.web_require_job_access(p_id uuid, p_worker uuid) returns void
language plpgsql stable security definer set search_path = public as $$
declare v_hotel uuid;
begin
  perform public.web_require_member();
  perform public.web_require_worker(p_worker);
  select hotel_id into v_hotel from public.jobs where id = p_id;
  if not found then raise exception 'job % not found', p_id using errcode = 'P0002'; end if;
  if v_hotel is null or not public.owns_hotel(v_hotel) then
    raise exception 'not the owner of job %', p_id using errcode = '42501';
  end if;
end $$;

-- Same semantics as complete_job (incl. check_hotel_complete). Returns the job, or no row if this worker
-- no longer holds it.
create or replace function public.web_complete_job(p_id uuid, p_worker uuid)
returns setof public.jobs language plpgsql security definer set search_path = public as $$
begin
  perform public.web_require_job_access(p_id, p_worker);
  perform public.web_trust();
  update public.workers set last_seen = now() where id = p_worker;
  return query select * from public.complete_job(p_id, p_worker::text);
end $$;

-- Same semantics as fail_job (retry with delay until max_attempts; slot_unfilled + check_hotel_complete when a
-- slot-level job fails for good). p_permanent (or p_retry = false) => failed now. p_keep_attempt => requeue
-- without consuming an attempt (IG breaker / budget).
create or replace function public.web_fail_job(p_id uuid, p_worker uuid, p_error text,
                                               p_retry_delay_seconds int default 30, p_retry boolean default true,
                                               p_permanent boolean default false, p_keep_attempt boolean default false)
returns setof public.jobs language plpgsql security definer set search_path = public as $$
begin
  perform public.web_require_job_access(p_id, p_worker);
  perform public.web_trust();
  update public.workers set last_seen = now() where id = p_worker;
  return query select * from public.fail_job(p_id, p_worker::text, p_error, p_retry_delay_seconds,
                                             coalesce(p_retry, true) and not coalesce(p_permanent, false),
                                             coalesce(p_keep_attempt, false) and not coalesce(p_permanent, false));
end $$;

-- Lease heartbeat. true while this worker still holds the job.
create or replace function public.web_touch_job(p_id uuid, p_worker uuid)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  perform public.web_require_job_access(p_id, p_worker);
  update public.workers set last_seen = now() where id = p_worker;
  return public.touch_job(p_id, p_worker::text);
end $$;

-- Manual retry (Jobs page) of a failed/done job of the caller's hotel.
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
  perform public.web_trust();
  return public.retry_job(p_id);
end $$;

-- Stale running jobs of the caller's hotels (no heartbeat for p_timeout) -> queued, or failed when exhausted.
create or replace function public.web_requeue_stale(p_timeout interval default interval '2 minutes')
returns int language plpgsql security definer set search_path = public as $$
declare uid uuid; r public.jobs; n int := 0;
begin
  uid := public.web_require_member();
  for r in
    update public.jobs j
       set status = case when attempts < max_attempts then 'queued' else 'failed' end,
           locked_by = null,
           not_before = now(),
           finished_at = case when attempts < max_attempts then null else now() end,
           error = case when attempts < max_attempts then 'requeued: stale lock' else 'failed: stale lock, attempts exhausted' end
     where j.status = 'running' and coalesce(j.heartbeat_at, j.started_at) < now() - p_timeout
       and j.hotel_id in (select id from public.hotels where owner_id = uid)
    returning j.*
  loop
    perform public.log_job_event(r, case when r.status = 'failed' then 'job_failed' else 'job_retry' end,
                                 jsonb_build_object('stale', true));
    n := n + 1;
  end loop;
  return n;
end $$;

-- QC (web) ------------------------------------------------------------------------------------------------
-- Like replace_clip_reel, but a next reel counts as "raw available" only when raw_local (the owner's disk).
create or replace function public.web_replace_clip_reel(p_clip_id uuid, p_reason text default 'qc_reject')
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
    j := public.enqueue_job('inspect_and_cut', 'cloud',
          jsonb_build_object('hotelId', c.hotel_id, 'reelId', nxt.id, 'category', c.category, 'slot', c.slot, 'version', c.version + 1),
          'inspect_and_cut:' || nxt.id || ':' || c.slot || ':' || (c.version + 1));
  else
    j := public.enqueue_job('download_reel', 'local',
          jsonb_build_object('hotelId', c.hotel_id, 'reelId', nxt.id, 'igCode', nxt.ig_code, 'category', c.category,
                             'slot', c.slot, 'version', c.version + 1),
          'download_reel:' || nxt.id);
  end if;
  insert into public.events (entity, entity_id, hotel_id, kind, data)
  values ('clip', c.id::text, c.hotel_id, 'reel_replaced',
          jsonb_build_object('category', c.category, 'slot', c.slot, 'fromReel', c.reel_id, 'toReel', nxt.id, 'jobId', j.id, 'reason', p_reason));
  return j.id;
end $$;

-- Same as apply_qc_action; hotel owner or admin only; the clip file is local (local_name) or in storage.
-- p_reject_code is stored on the clip (clips.reject_code) and in the event. Returns {clip, enqueued_job_id}.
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
  perform public.web_trust();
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
    j := public.enqueue_job('revise_clip', 'cloud',
           jsonb_build_object('hotelId', c.hotel_id, 'clipId', c.id, 'remark', coalesce(nullif(p_remark, ''), 'needs editing')),
           'revise_clip:' || c.id);
    job_id := j.id;
  else
    job_id := public.web_replace_clip_reel(c.id, coalesce('qc_reject:' || nullif(p_reject_code, ''), 'qc_reject'));
  end if;
  select * into c from public.clips where id = c.id;
  return jsonb_build_object('clip', to_jsonb(c), 'enqueued_job_id', job_id);
end $$;

-- Workers / Instagram pacing -----------------------------------------------------------------------------------
-- Upsert the caller's worker row. A new worker inherits the caller's current IG pause.
create or replace function public.web_worker_heartbeat(p_worker uuid, p_browser text default null,
                                                       p_ext_version text default null, p_app_version text default null,
                                                       p_ig_status text default null)
returns public.workers language plpgsql security definer set search_path = public as $$
declare uid uuid; v public.workers;
begin
  uid := public.web_require_member();
  if p_worker is null then raise exception 'p_worker required' using errcode = '22023'; end if;
  select * into v from public.workers where id = p_worker for update;
  if v.id is not null and v.user_id <> uid then
    raise exception 'worker % belongs to another user', p_worker using errcode = '42501';
  end if;
  if v.id is null then
    insert into public.workers (id, user_id, browser, ext_version, app_version, last_seen, ig_status, ig_paused_until)
    values (p_worker, uid, p_browser, p_ext_version, p_app_version, now(), coalesce(p_ig_status, 'unknown'),
            (select max(ig_paused_until) from public.workers where user_id = uid and ig_paused_until > now()))
    returning * into v;
  else
    update public.workers
       set browser = coalesce(p_browser, browser), ext_version = coalesce(p_ext_version, ext_version),
           app_version = coalesce(p_app_version, app_version), ig_status = coalesce(p_ig_status, ig_status),
           last_seen = now()
     where id = p_worker returning * into v;
  end if;
  return v;
end $$;

-- Take p_n Instagram requests from the caller's daily budget (shared by all their workers, UTC day).
-- Limit = p_worker's daily_budget. true = allowed (counted on p_worker), false = budget exhausted.
create or replace function public.web_ig_take_budget(p_worker uuid, p_n int default 1)
returns boolean language plpgsql security definer set search_path = public as $$
declare uid uuid; used int; lim int;
begin
  uid := public.web_require_member();
  perform public.web_require_worker(p_worker);
  if coalesce(p_n, 0) < 1 then raise exception 'p_n must be >= 1' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('ig_budget:' || uid::text, 0));
  select coalesce(sum(requests_today) filter (where requests_day = current_date), 0) into used
    from public.workers where user_id = uid;
  select daily_budget into lim from public.workers where id = p_worker;
  if used + p_n > lim then return false; end if;
  update public.workers
     set requests_today = case when requests_day = current_date then requests_today + p_n else p_n end,
         requests_day = current_date, last_seen = now()
   where id = p_worker;
  return true;
end $$;

-- IG circuit breaker: pause (or resume with p_until <= now() / null) all of the caller's workers.
create or replace function public.web_ig_pause(p_until timestamptz, p_status text default null)
returns void language plpgsql security definer set search_path = public as $$
declare uid uuid;
begin
  uid := public.web_require_member();
  update public.workers
     set ig_paused_until = case when p_until > now() then p_until else null end,
         ig_status = coalesce(p_status, ig_status)
   where user_id = uid;
  insert into public.events (entity, entity_id, kind, data)
  values ('runner', uid::text, case when p_until > now() then 'ig_paused' else 'ig_resumed' end,
          jsonb_build_object('until', p_until, 'status', p_status));
end $$;

-- Admin: hand a hotel to another active team member. Raw reels are on the old owner's disk -> raw_local=false;
-- running jobs go back to queued (attempt not consumed) so the new owner's browser claims them.
create or replace function public.web_assign_hotel(p_hotel_id uuid, p_owner uuid)
returns void language plpgsql security definer set search_path = public as $$
declare old_owner uuid; r public.jobs;
begin
  perform public.web_require_member();
  if not public.is_admin() then raise exception 'admin only' using errcode = '42501'; end if;
  if not exists (select 1 from public.profiles where user_id = p_owner and active) then
    raise exception 'user % is not an active team member', p_owner using errcode = '22023';
  end if;
  select owner_id into old_owner from public.hotels where id = p_hotel_id for update;
  if not found then raise exception 'hotel % not found', p_hotel_id using errcode = 'P0002'; end if;
  update public.hotels set owner_id = p_owner where id = p_hotel_id;
  update public.reels set raw_local = false where hotel_id = p_hotel_id and raw_local;
  for r in
    update public.jobs
       set status = 'queued', locked_by = null, not_before = now(), attempts = greatest(attempts - 1, 0),
           error = 'requeued: hotel reassigned'
     where hotel_id = p_hotel_id and status = 'running'
    returning *
  loop
    perform public.log_job_event(r, 'job_retry', jsonb_build_object('reassigned', true));
  end loop;
  insert into public.events (entity, entity_id, hotel_id, kind, data)
  values ('hotel', p_hotel_id::text, p_hotel_id, 'hotel_assigned',
          jsonb_build_object('from', old_owner, 'to', p_owner));
end $$;

-- grants ------------------------------------------------------------------------------------------------------
revoke all on function public.require_admin_or_trusted() from public, anon, authenticated;
revoke all on function public.web_trust() from public, anon, authenticated;
revoke all on function public.web_require_member() from public, anon, authenticated;
revoke all on function public.web_require_worker(uuid) from public, anon, authenticated;
revoke all on function public.web_require_job_access(uuid, uuid) from public, anon, authenticated;
revoke all on function public.web_replace_clip_reel(uuid, text) from public, anon, authenticated;
revoke all on function public.job_runner_for(text) from public, anon;
grant execute on function public.job_runner_for(text) to authenticated, service_role;

revoke all on function public.web_import_hotels(jsonb) from public, anon;
revoke all on function public.web_enqueue_job(text, jsonb, text, timestamptz) from public, anon;
revoke all on function public.web_claim_job(uuid, text[]) from public, anon;
revoke all on function public.web_complete_job(uuid, uuid) from public, anon;
revoke all on function public.web_fail_job(uuid, uuid, text, int, boolean, boolean, boolean) from public, anon;
revoke all on function public.web_touch_job(uuid, uuid) from public, anon;
revoke all on function public.web_retry_job(uuid) from public, anon;
revoke all on function public.web_requeue_stale(interval) from public, anon;
revoke all on function public.web_apply_qc_action(uuid, text, int, text, text) from public, anon;
revoke all on function public.web_worker_heartbeat(uuid, text, text, text, text) from public, anon;
revoke all on function public.web_ig_take_budget(uuid, int) from public, anon;
revoke all on function public.web_ig_pause(timestamptz, text) from public, anon;
revoke all on function public.web_assign_hotel(uuid, uuid) from public, anon;
grant execute on function public.web_import_hotels(jsonb) to authenticated;
grant execute on function public.web_enqueue_job(text, jsonb, text, timestamptz) to authenticated;
grant execute on function public.web_claim_job(uuid, text[]) to authenticated;
grant execute on function public.web_complete_job(uuid, uuid) to authenticated;
grant execute on function public.web_fail_job(uuid, uuid, text, int, boolean, boolean, boolean) to authenticated;
grant execute on function public.web_touch_job(uuid, uuid) to authenticated;
grant execute on function public.web_retry_job(uuid) to authenticated;
grant execute on function public.web_requeue_stale(interval) to authenticated;
grant execute on function public.web_apply_qc_action(uuid, text, int, text, text) to authenticated;
grant execute on function public.web_worker_heartbeat(uuid, text, text, text, text) to authenticated;
grant execute on function public.web_ig_take_budget(uuid, int) to authenticated;
grant execute on function public.web_ig_pause(timestamptz, text) to authenticated;
grant execute on function public.web_assign_hotel(uuid, uuid) to authenticated;

-- MVP grants unchanged (guarded above).
revoke all on function public.enqueue_job(text, text, jsonb, text, timestamptz, int) from public, anon;
revoke all on function public.retry_job(uuid) from public, anon;
revoke all on function public.apply_qc_action(uuid, text, int, text, text) from public, anon;
grant execute on function public.enqueue_job(text, text, jsonb, text, timestamptz, int) to authenticated, service_role;
grant execute on function public.retry_job(uuid) to authenticated, service_role;
grant execute on function public.apply_qc_action(uuid, text, int, text, text) to authenticated, service_role;

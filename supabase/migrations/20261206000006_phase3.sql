-- P3.1 Phase 3 contract additions (ADR-002 §10; review S1, S2, S4, S11; carry-overs P3.1a, P3.1f, P3.2a).
-- (a) "hotel done" decided in one place: check_hotel_complete, re-run by complete_job for every non-export job of a hotel
--     (fixes P3.1a: a slot that ends unfilled inside a running inspect/revise job no longer blocks the export).
--     New hotel statuses: 'exporting' (export job enqueued) and terminal 'no_usable_clips' (go hotel, nothing approved,
--     nothing left to review or source). Pending clips move a 'sourcing' hotel to 'reviewing' (S11).
-- (b) views hotel_summary / hotel_costs (security_invoker, RLS applies).
-- (c) worker-only RPCs revoked from authenticated; apply_qc_action takes the user from auth.uid().
-- (d) fail_job(p_keep_attempt): circuit-breaker / budget requeue does not consume an attempt (P3.1f).
-- (e) runners.daily_budget.

-- (a) statuses -------------------------------------------------------------
alter table public.hotels drop constraint if exists hotels_status_check;
alter table public.hotels add constraint hotels_status_check check (status in
  ('new','finding','listing','scouting','sourcing','reviewing','exporting','exported','skipped','not_found','no_usable_clips'));

create or replace function public.log_hotel_status(p_hotel_id uuid, p_from text, p_to text, p_reason text)
returns void language sql security definer set search_path = public as $$
  insert into public.events (entity, entity_id, hotel_id, kind, data)
  values ('hotel', p_hotel_id::text, p_hotel_id, 'hotel_status',
          jsonb_build_object('hotelId', p_hotel_id, 'from', p_from, 'to', p_to, 'reason', p_reason));
$$;

-- The single "is this hotel done?" decision. Safe to call any time (idempotent):
--   pending current clips           -> sourcing => reviewing, return null
--   needs_editing clips / active pipeline jobs (find..inspect, revise) -> null
--   >= 1 approved                    -> enqueue export_hotel (dedupe export:{hotel}:{n}), status exporting, return job id
--   0 approved (all rejected/unfilled) -> terminal 'no_usable_clips', return null
-- Only hotels in sourcing/reviewing/exporting are decided (earlier stages and terminal statuses are left alone).
create or replace function public.check_hotel_complete(p_hotel_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare h public.hotels; n_approved int; v public.jobs;
begin
  select * into h from public.hotels where id = p_hotel_id for update;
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
  v := public.enqueue_job('export_hotel', 'cloud',
         jsonb_build_object('hotelId', p_hotel_id, 'portalId', h.portal_id),
         'export:' || p_hotel_id || ':' || n_approved);
  if h.status <> 'exporting' then
    update public.hotels set status = 'exporting' where id = p_hotel_id;
    perform public.log_hotel_status(p_hotel_id, h.status, 'exporting', 'export_enqueued');
  end if;
  return v.id;
end $$;

-- complete_job: after marking done, re-run the hotel decision (the job no longer counts as running).
create or replace function public.complete_job(p_id uuid, p_worker text)
returns setof public.jobs language plpgsql security definer set search_path = public as $$
declare v public.jobs;
begin
  update public.jobs set status = 'done', finished_at = now(), locked_by = null, error = null
   where id = p_id and status = 'running' and locked_by = p_worker
  returning * into v;
  if v.id is null then return; end if;
  perform public.log_job_event(v, 'job_done',
    jsonb_build_object('worker', p_worker,
                       'durationMs', (extract(epoch from (v.finished_at - v.started_at)) * 1000)::bigint));
  if v.hotel_id is not null and v.type <> 'export_hotel'
     and exists (select 1 from public.hotels where id = v.hotel_id) then
    perform public.check_hotel_complete(v.hotel_id);
  end if;
  return next v;
end $$;

-- (d) fail_job with p_keep_attempt: requeue without consuming an attempt (IG circuit breaker / budget).
drop function if exists public.fail_job(uuid, text, text, int, boolean);
create or replace function public.fail_job(p_id uuid, p_worker text, p_error text,
                                           p_retry_delay_seconds int default 30, p_retry boolean default true,
                                           p_keep_attempt boolean default false)
returns setof public.jobs language plpgsql security definer set search_path = public as $$
declare v public.jobs;
begin
  select * into v from public.jobs where id = p_id and status = 'running' and locked_by = p_worker for update;
  if v.id is null then return; end if;
  if p_retry and (p_keep_attempt or v.attempts < v.max_attempts) then
    update public.jobs
       set status = 'queued', locked_by = null, error = p_error,
           attempts = case when p_keep_attempt then greatest(attempts - 1, 0) else attempts end,
           not_before = now() + make_interval(secs => greatest(coalesce(p_retry_delay_seconds, 0), 0))
     where id = p_id returning * into v;
    perform public.log_job_event(v, 'job_retry',
      jsonb_build_object('worker', p_worker, 'error', p_error, 'notBefore', v.not_before, 'keptAttempt', p_keep_attempt));
  else
    update public.jobs set status = 'failed', locked_by = null, error = p_error, finished_at = now()
     where id = p_id returning * into v;
    perform public.log_job_event(v, 'job_failed', jsonb_build_object('worker', p_worker, 'error', p_error));
  end if;
  return next v;
end $$;

-- claim_job(p_hotel_ids): optional scope so tests / the pipeline demo only claim their own hotels' jobs
-- (null = any job, the normal worker behaviour).
drop function if exists public.claim_job(text, text);
create or replace function public.claim_job(p_runner text, p_worker text, p_hotel_ids uuid[] default null)
returns setof public.jobs language plpgsql security definer set search_path = public as $$
declare v public.jobs;
begin
  update public.jobs j
     set status = 'running', locked_by = p_worker, started_at = now(), heartbeat_at = now(),
         finished_at = null, attempts = j.attempts + 1
   where j.id = (
     select id from public.jobs
      where status = 'queued' and runner = p_runner and not_before <= now()
        and (p_hotel_ids is null or hotel_id = any(p_hotel_ids))
      order by not_before, created_at
      limit 1
      for update skip locked)
  returning j.* into v;
  if v.id is not null then
    perform public.log_job_event(v, 'job_started', jsonb_build_object('worker', p_worker));
    return next v;
  end if;
  return;
end $$;

-- (c) apply_qc_action: user comes from auth.uid(); p_user is kept for call compatibility and only used for
-- service-role callers (auth.uid() is null there).
create or replace function public.apply_qc_action(
  p_clip_id uuid, p_action text, p_rating int default null, p_remark text default null, p_user text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.clips; target text; maxv int; job_id uuid := null; j public.jobs; v_user text;
begin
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

-- (e) runners.daily_budget (IG runner writes IG_DAILY_BUDGET on start) -----
alter table public.runners add column if not exists daily_budget int not null default 300 check (daily_budget >= 0);

-- (b) views ----------------------------------------------------------------
create or replace view public.hotel_costs with (security_invoker = true) as
  select hotel_id,
         count(*)::int as llm_calls,
         coalesce(round(sum(coalesce((data->>'costUsd')::numeric, 0)), 6), 0)::numeric(12,6) as cost_usd
    from public.events
   where kind = 'llm_call' and hotel_id is not null
   group by hotel_id;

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
         h.created_at, h.updated_at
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

revoke all on public.hotel_costs, public.hotel_summary from public, anon;
grant select on public.hotel_costs, public.hotel_summary to authenticated, service_role;

-- (c) grants -----------------------------------------------------------------
-- Worker / IG runner only (service role). Web keeps enqueue_job (import), retry_job, apply_qc_action.
revoke all on function public.claim_job(text, text, uuid[]) from public, anon, authenticated;
revoke all on function public.complete_job(uuid, text) from public, anon, authenticated;
revoke all on function public.fail_job(uuid, text, text, int, boolean, boolean) from public, anon, authenticated;
revoke all on function public.touch_job(uuid, text) from public, anon, authenticated;
revoke all on function public.requeue_stale_jobs(interval) from public, anon, authenticated;
revoke all on function public.pause_runner_jobs(text, timestamptz) from public, anon, authenticated;
revoke all on function public.replace_clip_reel(uuid, text) from public, anon, authenticated;
revoke all on function public.check_hotel_complete(uuid) from public, anon, authenticated;
revoke all on function public.log_hotel_status(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.claim_job(text, text, uuid[]) to service_role;
grant execute on function public.complete_job(uuid, text) to service_role;
grant execute on function public.fail_job(uuid, text, text, int, boolean, boolean) to service_role;
grant execute on function public.touch_job(uuid, text) to service_role;
grant execute on function public.requeue_stale_jobs(interval) to service_role;
grant execute on function public.pause_runner_jobs(text, timestamptz) to service_role;
grant execute on function public.replace_clip_reel(uuid, text) to service_role;
grant execute on function public.check_hotel_complete(uuid) to service_role;
grant execute on function public.log_hotel_status(uuid, text, text, text) to service_role;

revoke all on function public.apply_qc_action(uuid, text, int, text, text) from public, anon;
grant execute on function public.apply_qc_action(uuid, text, int, text, text) to authenticated, service_role;
revoke all on function public.retry_job(uuid) from public, anon;
grant execute on function public.retry_job(uuid) to authenticated, service_role;

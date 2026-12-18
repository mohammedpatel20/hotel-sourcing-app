-- Gate 3 Should-fix (docs/reviews/phase-3.md), applied by ORC before the Phase 4 pilot.
-- SF3: replace_clip_reel picks the next reel with SKIP LOCKED. Without it, two concurrent rejects in the
--      same category made the second one wait, re-check `not picked` after the first committed, and
--      return no row -> spurious slot_unfilled.
create or replace function public.replace_clip_reel(p_clip_id uuid, p_reason text default 'qc_reject')
returns uuid language plpgsql security definer set search_path = public as $$
declare c public.clips; r public.reels; nxt public.reels; j public.jobs; ph text; export_id uuid;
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
  select portal_id into ph from public.hotels where id = c.hotel_id;
  if nxt.raw_path is not null then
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

-- SF1: a permanently failed pipeline job must not leave the hotel stuck. When a slot-level job
--      (download_reel / inspect_and_cut / revise_clip) fails for good, record the slot as unfilled and
--      re-run the single hotel decision (check_hotel_complete), exactly like complete_job does.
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
    if v.hotel_id is not null and v.type in ('download_reel','inspect_and_cut','revise_clip')
       and exists (select 1 from public.hotels where id = v.hotel_id) then
      insert into public.events (entity, entity_id, hotel_id, kind, data)
      values ('job', v.id::text, v.hotel_id, 'slot_unfilled',
              jsonb_build_object('category', v.payload->>'category', 'slot', v.payload->'slot',
                                 'version', v.payload->'version', 'reason', 'job_failed', 'jobType', v.type));
      perform public.check_hotel_complete(v.hotel_id);
    end if;
  end if;
  return next v;
end $$;

revoke all on function public.replace_clip_reel(uuid, text) from public, anon, authenticated;
grant execute on function public.replace_clip_reel(uuid, text) to service_role;
revoke all on function public.fail_job(uuid, text, text, int, boolean, boolean) from public, anon, authenticated;
grant execute on function public.fail_job(uuid, text, text, int, boolean, boolean) to service_role;

-- P1.1 job queue functions. Call via supabase.rpc(...). Workers use the service role key.
-- Every transition writes an events row (entity 'job', kind job_enqueued|job_started|job_done|job_retry|job_failed).

create or replace function public.log_job_event(p_job public.jobs, p_kind text, p_data jsonb default '{}')
returns void language sql security definer set search_path = public as $$
  insert into public.events (entity, entity_id, hotel_id, kind, data)
  values ('job', p_job.id::text, p_job.hotel_id, p_kind,
          jsonb_build_object('type', p_job.type, 'runner', p_job.runner, 'attempts', p_job.attempts) || coalesce(p_data, '{}'));
$$;

-- Idempotent enqueue: same dedupe_key returns the existing job instead of inserting.
create or replace function public.enqueue_job(
  p_type text, p_runner text, p_payload jsonb, p_dedupe_key text default null,
  p_not_before timestamptz default null, p_max_attempts int default 3)
returns public.jobs language plpgsql security definer set search_path = public as $$
declare v public.jobs;
begin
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

-- Claim the oldest runnable job for a runner. Returns 0 or 1 rows: use .rpc('claim_job', ...).maybeSingle().
create or replace function public.claim_job(p_runner text, p_worker text)
returns setof public.jobs language plpgsql security definer set search_path = public as $$
declare v public.jobs;
begin
  update public.jobs j
     set status = 'running', locked_by = p_worker, started_at = now(),
         finished_at = null, attempts = j.attempts + 1
   where j.id = (
     select id from public.jobs
      where status = 'queued' and runner = p_runner and not_before <= now()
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

create or replace function public.complete_job(p_id uuid)
returns public.jobs language plpgsql security definer set search_path = public as $$
declare v public.jobs;
begin
  update public.jobs set status = 'done', finished_at = now(), locked_by = null, error = null
   where id = p_id returning * into v;
  if v.id is null then raise exception 'job % not found', p_id using errcode = 'P0002'; end if;
  perform public.log_job_event(v, 'job_done',
    jsonb_build_object('durationMs', (extract(epoch from (v.finished_at - v.started_at)) * 1000)::bigint));
  return v;
end $$;

-- Retry with delay until max_attempts, then failed. p_retry_delay_seconds <= 0 or null => 0.
-- Pass p_retry := false for non-retryable errors (goes straight to failed).
create or replace function public.fail_job(p_id uuid, p_error text, p_retry_delay_seconds int default 30, p_retry boolean default true)
returns public.jobs language plpgsql security definer set search_path = public as $$
declare v public.jobs;
begin
  select * into v from public.jobs where id = p_id for update;
  if v.id is null then raise exception 'job % not found', p_id using errcode = 'P0002'; end if;
  if p_retry and v.attempts < v.max_attempts then
    update public.jobs
       set status = 'queued', locked_by = null, error = p_error,
           not_before = now() + make_interval(secs => greatest(coalesce(p_retry_delay_seconds, 0), 0))
     where id = p_id returning * into v;
    perform public.log_job_event(v, 'job_retry', jsonb_build_object('error', p_error, 'notBefore', v.not_before));
  else
    update public.jobs set status = 'failed', locked_by = null, error = p_error, finished_at = now()
     where id = p_id returning * into v;
    perform public.log_job_event(v, 'job_failed', jsonb_build_object('error', p_error));
  end if;
  return v;
end $$;

-- Manual retry from the Jobs page: failed (or done) job back to queued with a fresh attempt budget.
create or replace function public.retry_job(p_id uuid)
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

-- Restart safety: running jobs whose started_at is older than p_timeout go back to queued (or failed once
-- attempts are exhausted, so a crash-looping job cannot retry forever). Returns count.
create or replace function public.requeue_stale_jobs(p_timeout interval default interval '15 minutes')
returns int language plpgsql security definer set search_path = public as $$
declare r public.jobs; n int := 0;
begin
  for r in
    update public.jobs
       set status = case when attempts < max_attempts then 'queued' else 'failed' end,
           locked_by = null,
           not_before = now(),
           finished_at = case when attempts < max_attempts then null else now() end,
           error = case when attempts < max_attempts then 'requeued: stale lock' else 'failed: stale lock, attempts exhausted' end
     where status = 'running' and started_at < now() - p_timeout
    returning *
  loop
    perform public.log_job_event(r, case when r.status = 'failed' then 'job_failed' else 'job_retry' end,
                                 jsonb_build_object('stale', true));
    n := n + 1;
  end loop;
  return n;
end $$;

-- Runners: pause all local jobs (IG circuit breaker), used by the IG runner.
create or replace function public.pause_runner_jobs(p_runner text, p_until timestamptz)
returns int language sql security definer set search_path = public as $$
  with u as (
    update public.jobs set not_before = greatest(not_before, p_until)
     where status = 'queued' and runner = p_runner returning 1)
  select count(*)::int from u;
$$;

revoke all on function public.log_job_event(public.jobs, text, jsonb) from public, anon, authenticated;
revoke all on function public.enqueue_job(text, text, jsonb, text, timestamptz, int) from public, anon;
revoke all on function public.claim_job(text, text) from public, anon;
revoke all on function public.complete_job(uuid) from public, anon;
revoke all on function public.fail_job(uuid, text, int, boolean) from public, anon;
revoke all on function public.retry_job(uuid) from public, anon;
revoke all on function public.requeue_stale_jobs(interval) from public, anon;
revoke all on function public.pause_runner_jobs(text, timestamptz) from public, anon;
grant execute on function public.enqueue_job(text, text, jsonb, text, timestamptz, int) to authenticated, service_role;
grant execute on function public.claim_job(text, text) to authenticated, service_role;
grant execute on function public.complete_job(uuid) to authenticated, service_role;
grant execute on function public.fail_job(uuid, text, int, boolean) to authenticated, service_role;
grant execute on function public.retry_job(uuid) to authenticated, service_role;
grant execute on function public.requeue_stale_jobs(interval) to authenticated, service_role;
grant execute on function public.pause_runner_jobs(text, timestamptz) to authenticated, service_role;
grant execute on function public.log_job_event(public.jobs, text, jsonb) to service_role;

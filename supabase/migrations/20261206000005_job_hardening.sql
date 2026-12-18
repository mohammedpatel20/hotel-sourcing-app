-- P2.3 job hardening (ADR-002 §4, review should-fix 6, 7).
-- complete_job / fail_job take p_worker and only act on a job this worker still holds (status running, locked_by = p_worker);
-- otherwise they are a no-op returning null (job was requeued as stale and maybe re-claimed elsewhere).
-- jobs.heartbeat_at + touch_job: the loop heartbeats every 30 s; requeue_stale_jobs uses coalesce(heartbeat_at, started_at), 2 min.

alter table public.jobs add column if not exists heartbeat_at timestamptz;

-- claim_job: also reset heartbeat_at on claim.
create or replace function public.claim_job(p_runner text, p_worker text)
returns setof public.jobs language plpgsql security definer set search_path = public as $$
declare v public.jobs;
begin
  update public.jobs j
     set status = 'running', locked_by = p_worker, started_at = now(), heartbeat_at = now(),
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

drop function if exists public.complete_job(uuid);
drop function if exists public.fail_job(uuid, text, int, boolean);

-- Returns the updated job, or no row (null) if this worker no longer holds it.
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
  return next v;
end $$;

-- Retry with delay until max_attempts, then failed. p_retry := false => straight to failed.
-- Returns the updated job, or no row if this worker no longer holds it.
create or replace function public.fail_job(p_id uuid, p_worker text, p_error text,
                                           p_retry_delay_seconds int default 30, p_retry boolean default true)
returns setof public.jobs language plpgsql security definer set search_path = public as $$
declare v public.jobs;
begin
  select * into v from public.jobs where id = p_id and status = 'running' and locked_by = p_worker for update;
  if v.id is null then return; end if;
  if p_retry and v.attempts < v.max_attempts then
    update public.jobs
       set status = 'queued', locked_by = null, error = p_error,
           not_before = now() + make_interval(secs => greatest(coalesce(p_retry_delay_seconds, 0), 0))
     where id = p_id returning * into v;
    perform public.log_job_event(v, 'job_retry',
      jsonb_build_object('worker', p_worker, 'error', p_error, 'notBefore', v.not_before));
  else
    update public.jobs set status = 'failed', locked_by = null, error = p_error, finished_at = now()
     where id = p_id returning * into v;
    perform public.log_job_event(v, 'job_failed', jsonb_build_object('worker', p_worker, 'error', p_error));
  end if;
  return next v;
end $$;

-- Lease heartbeat. Returns true if this worker still holds the job.
create or replace function public.touch_job(p_id uuid, p_worker text)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  update public.jobs set heartbeat_at = now() where id = p_id and status = 'running' and locked_by = p_worker;
  return found;
end $$;

-- Stale = no heartbeat (or start) for p_timeout. Exhausted jobs fail instead of looping.
drop function if exists public.requeue_stale_jobs(interval);
create or replace function public.requeue_stale_jobs(p_timeout interval default interval '2 minutes')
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
     where status = 'running' and coalesce(heartbeat_at, started_at) < now() - p_timeout
    returning *
  loop
    perform public.log_job_event(r, case when r.status = 'failed' then 'job_failed' else 'job_retry' end,
                                 jsonb_build_object('stale', true));
    n := n + 1;
  end loop;
  return n;
end $$;

drop index if exists public.jobs_running_idx;
create index jobs_running_idx on public.jobs (coalesce(heartbeat_at, started_at)) where status = 'running';

revoke all on function public.claim_job(text, text) from public, anon;
revoke all on function public.complete_job(uuid, text) from public, anon;
revoke all on function public.fail_job(uuid, text, text, int, boolean) from public, anon;
revoke all on function public.touch_job(uuid, text) from public, anon;
revoke all on function public.requeue_stale_jobs(interval) from public, anon;
grant execute on function public.claim_job(text, text) to authenticated, service_role;
grant execute on function public.complete_job(uuid, text) to authenticated, service_role;
grant execute on function public.fail_job(uuid, text, text, int, boolean) to authenticated, service_role;
grant execute on function public.touch_job(uuid, text) to authenticated, service_role;
grant execute on function public.requeue_stale_jobs(interval) to authenticated, service_role;

-- W1.2 MVP worker / browser app isolation on a shared database.
-- (a) hotels.owner_id has no default: MVP imports (service role or MVP dashboard) stay unowned (owner_id null),
--     web imports set the owner explicitly (web_import_hotels / RLS owner_insert).
-- (b) MVP claim_job only claims jobs of unowned hotels; owned hotels are processed by their owner's browser
--     (web_claim_job). Otherwise a running MVP worker (hsa-worker) would take the web app's jobs.
alter table public.hotels alter column owner_id drop default;

create or replace function public.claim_job(p_runner text, p_worker text, p_hotel_ids uuid[] default null)
returns setof public.jobs language plpgsql security definer set search_path = public as $$
declare v public.jobs;
begin
  update public.jobs j
     set status = 'running', locked_by = p_worker, started_at = now(), heartbeat_at = now(),
         finished_at = null, attempts = j.attempts + 1
   where j.id = (
     select q.id from public.jobs q
      where q.status = 'queued' and q.runner = p_runner and q.not_before <= now()
        and (p_hotel_ids is null or q.hotel_id = any(p_hotel_ids))
        and not exists (select 1 from public.hotels h where h.id = q.hotel_id and h.owner_id is not null)
      order by q.not_before, q.created_at
      limit 1
      for update of q skip locked)
  returning j.* into v;
  if v.id is not null then
    perform public.log_job_event(v, 'job_started', jsonb_build_object('worker', p_worker));
    return next v;
  end if;
  return;
end $$;

revoke all on function public.claim_job(text, text, uuid[]) from public, anon, authenticated;
grant execute on function public.claim_job(text, text, uuid[]) to service_role;

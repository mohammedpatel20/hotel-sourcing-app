-- Finish what is already on this computer (cut, revise, export) before downloading more, so the first clip is ready
-- for review as early as possible. Otherwise identical to 20261207000010.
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
      order by (q.type in ('inspect_and_cut','revise_clip','export_hotel')) desc, q.not_before, q.created_at
      limit 1
      for update of q skip locked)
  returning j.* into v;
  if v.id is not null then
    perform public.log_job_event(v, 'job_started', jsonb_build_object('worker', p_worker::text, 'userId', uid));
    return next v;
  end if;
  return;
end $$;

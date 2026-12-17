-- "Try now": make the hotel's waiting jobs runnable immediately and requeue its failed ones.
-- Returns the number of jobs that are now queued. Owner or admin only. The Instagram safety pause still applies (claim).
create or replace function public.web_run_now(p_hotel_id uuid)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  perform public.web_require_member();
  if not public.owns_hotel(p_hotel_id) then
    raise exception 'not the owner of hotel %', p_hotel_id using errcode = '42501';
  end if;
  update public.jobs
     set status = 'queued', not_before = now(), locked_by = null, finished_at = null, started_at = null,
         attempts = case when status = 'failed' then 0 else attempts end
   where hotel_id = p_hotel_id and status in ('queued', 'failed');
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.web_run_now(uuid) from public, anon;
grant execute on function public.web_run_now(uuid) to authenticated;

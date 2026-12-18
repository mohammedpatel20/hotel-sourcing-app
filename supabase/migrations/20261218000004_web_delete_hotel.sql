-- Remove a hotel with its reels, clips, jobs and events (cascade). Owner or admin. Files on the owner's computer are
-- not touched here (the web app asks the extension to drop raw reels; finished clips stay in the user's folder).
create or replace function public.web_delete_hotel(p_hotel_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.web_require_member();
  if not exists (select 1 from public.hotels where id = p_hotel_id) then
    raise exception 'hotel % not found', p_hotel_id using errcode = 'P0002';
  end if;
  if not public.owns_hotel(p_hotel_id) then
    raise exception 'not the owner of hotel %', p_hotel_id using errcode = '42501';
  end if;
  delete from public.hotels where id = p_hotel_id;
end $$;
revoke all on function public.web_delete_hotel(uuid) from public, anon;
grant execute on function public.web_delete_hotel(uuid) to authenticated;

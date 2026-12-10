-- Reassign hands the hotel's clip files over to the new owner's computer (HANDOFF ARC open issue 4).
-- Clip files and raw reels live on the owner's disk. web_assign_hotel already resets reels.raw_local; it now also
-- clears clips.local_name, which means "no file on the current owner's computer". The new owner's pipeline
-- (apps/webapp/src/pipeline/materialize.ts) re-downloads the reel and re-cuts the same cut points into the same clip
-- id/version, then sets local_name again; the QC page shows the poster + "Preparing on this computer" meanwhile.
-- web_apply_qc_action keeps refusing QC of a clip without a file (local_name or storage_path), so nobody approves a
-- clip that cannot be exported. Signature, checks and grants unchanged (admin only, active target member).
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
  update public.clips set local_name = null where hotel_id = p_hotel_id and local_name is not null;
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

revoke all on function public.web_assign_hotel(uuid, uuid) from public, anon;
grant execute on function public.web_assign_hotel(uuid, uuid) to authenticated;

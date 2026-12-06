-- Fix deadlock found in Phase 4 prep (docs/reports/phase-4-prep.md).
-- Cause: concurrent complete_job calls for the same hotel each insert events rows (FK -> FOR KEY SHARE
-- on the hotel row), then check_hotel_complete did SELECT ... FOR UPDATE on that row, which conflicts with
-- the other transaction's KEY SHARE -> deadlock (40P01).
-- Fix: serialize the per-hotel decision with a transaction-scoped advisory lock and read the hotel row
-- without FOR UPDATE. Status UPDATEs take FOR NO KEY UPDATE, which does not conflict with KEY SHARE.
create or replace function public.check_hotel_complete(p_hotel_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare h public.hotels; n_approved int; v public.jobs;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_hotel_id::text, 0));
  select * into h from public.hotels where id = p_hotel_id;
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

revoke all on function public.check_hotel_complete(uuid) from public, anon, authenticated;
grant execute on function public.check_hotel_complete(uuid) to service_role;

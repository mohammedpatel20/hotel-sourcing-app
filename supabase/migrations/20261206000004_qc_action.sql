-- P2.1 atomic QC actions (ADR-002 §1). Error codes: P0002 = not found, HS409 = conflict.
-- NOTE: hotels.status has no 'exporting' value (CHECK in 000001); the hotel stays 'reviewing' until the export sets 'exported'.

-- Export is due when nothing is pending/needs_editing, nothing is being sourced, and at least one clip is approved.
-- Returns the export_hotel job id (existing one if already enqueued for this approved count) or null.
create or replace function public.check_hotel_complete(p_hotel_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare h public.hotels; n_approved int; v public.jobs;
begin
  select * into h from public.hotels where id = p_hotel_id for update;
  if h.id is null then raise exception 'hotel % not found', p_hotel_id using errcode = 'P0002'; end if;
  if exists (select 1 from public.clips_current where hotel_id = p_hotel_id and qc_status in ('pending','needs_editing')) then
    return null;
  end if;
  if exists (select 1 from public.jobs where hotel_id = p_hotel_id and status in ('queued','running')
             and type in ('find_account','list_reels','scout_reels','download_reel','inspect_and_cut')) then
    return null;
  end if;
  select count(*) into n_approved from public.clips_current where hotel_id = p_hotel_id and qc_status = 'approved';
  if n_approved = 0 then return null; end if;
  v := public.enqueue_job('export_hotel', 'cloud',
         jsonb_build_object('hotelId', p_hotel_id, 'portalId', h.portal_id),
         'export:' || p_hotel_id || ':' || n_approved);
  return v.id;
end $$;

-- Discard the clip's reel, pick the next same-category candidate, enqueue its download (or cut) for the same slot with version + 1.
-- Returns the enqueued job id, or null when no candidate (slot_unfilled; may then trigger export). Marks a pending/needs_editing clip rejected.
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
   limit 1 for update;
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

-- One atomic QC decision. Returns {clip: <clips row>, enqueued_job_id: uuid|null}.
create or replace function public.apply_qc_action(
  p_clip_id uuid, p_action text, p_rating int default null, p_remark text default null, p_user text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.clips; target text; maxv int; job_id uuid := null; j public.jobs;
begin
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
          jsonb_build_object('action', p_action, 'rating', p_rating, 'remark', p_remark, 'version', c.version, 'user', p_user));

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

revoke all on function public.check_hotel_complete(uuid) from public, anon;
revoke all on function public.replace_clip_reel(uuid, text) from public, anon;
revoke all on function public.apply_qc_action(uuid, text, int, text, text) from public, anon;
grant execute on function public.check_hotel_complete(uuid) to authenticated, service_role;
grant execute on function public.replace_clip_reel(uuid, text) to authenticated, service_role;
grant execute on function public.apply_qc_action(uuid, text, int, text, text) to authenticated, service_role;

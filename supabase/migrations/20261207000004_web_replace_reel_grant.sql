-- W1.2 follow-up (AIE request): web_replace_clip_reel callable by the browser pipeline (auto-reject after inspect),
-- hotel owner or admin only; clips_current exposes the web columns.

create or replace function public.web_replace_clip_reel(p_clip_id uuid, p_reason text default 'qc_reject')
returns uuid language plpgsql security definer set search_path = public as $$
declare c public.clips; nxt public.reels; j public.jobs; export_id uuid;
begin
  perform public.web_require_member();
  select * into c from public.clips where id = p_clip_id for update;
  if c.id is null then raise exception 'clip % not found', p_clip_id using errcode = 'P0002'; end if;
  if not public.owns_hotel(c.hotel_id) then
    raise exception 'not the owner of clip %', p_clip_id using errcode = '42501';
  end if;
  perform public.web_trust();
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
  if nxt.raw_local then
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

revoke all on function public.web_replace_clip_reel(uuid, text) from public, anon;
grant execute on function public.web_replace_clip_reel(uuid, text) to authenticated;

-- clips_current: same definition, `*` re-expanded so the web columns (local_name, sha256, poster_b64, reject_code)
-- are appended. size_bytes was already there.
create or replace view public.clips_current with (security_invoker = true) as
  select distinct on (hotel_id, category, slot) *
  from public.clips
  order by hotel_id, category, slot, version desc;

revoke all on public.clips_current from public, anon;
grant select on public.clips_current to authenticated, service_role;

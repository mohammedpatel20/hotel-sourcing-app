-- The client's upload form needs three ticks per clip: right hotel, IG handle verified, video matches the hotel.
-- Stored per clip (clips.checks) and required to approve in the web app. Codes = SUBMIT_CHECKS in packages/shared/src/rules.ts.
-- Clips approved before this migration keep checks = '{}' and export as "no". The MVP apply_qc_action is unchanged.

create function public.submit_checks() returns text[] language sql immutable set search_path = public as
$$ select array['right_hotel', 'ig_handle', 'video_match'] $$;
revoke all on function public.submit_checks() from public, anon, authenticated;

alter table public.clips
  add column checks text[] not null default '{}'
  constraint clips_checks_check check (checks <@ array['right_hotel', 'ig_handle', 'video_match']);

-- `*` re-expanded so clips_current has the new column.
create or replace view public.clips_current with (security_invoker = true) as
  select distinct on (hotel_id, category, slot) *
  from public.clips
  order by hotel_id, category, slot, version desc;

-- New parameter = new signature: drop the old one so PostgREST sees a single function.
drop function public.web_apply_qc_action(uuid, text, int, text, text);
create function public.web_apply_qc_action(p_clip_id uuid, p_action text, p_rating int default null,
                                                      p_remark text default null, p_reject_code text default null, p_checks text[] default '{}')
returns jsonb language plpgsql security definer set search_path = public as $$
declare uid uuid; c public.clips; target text; maxv int; checks_ text[]; job_id uuid := null; j public.jobs;
begin
  uid := public.web_require_member();
  target := case p_action when 'approve' then 'approved' when 'needs_editing' then 'needs_editing' when 'reject' then 'rejected' end;
  if target is null then raise exception 'invalid action %', p_action using errcode = '22023'; end if;
  select * into c from public.clips where id = p_clip_id for update;
  if c.id is null then raise exception 'clip % not found', p_clip_id using errcode = 'P0002'; end if;
  if not public.owns_hotel(c.hotel_id) then
    raise exception 'only the hotel owner or an admin can QC clip %', p_clip_id using errcode = '42501';
  end if;
  if c.qc_status = target then
    return jsonb_build_object('clip', to_jsonb(c), 'enqueued_job_id', null);
  end if;
  select max(version) into maxv from public.clips where hotel_id = c.hotel_id and category = c.category and slot = c.slot;
  if c.version <> maxv then raise exception 'clip % is not the current version', p_clip_id using errcode = 'HS409'; end if;
  if c.qc_status <> 'pending' then
    raise exception 'clip % already %', p_clip_id, c.qc_status using errcode = 'HS409';
  end if;
  if c.local_name is null and c.storage_path is null then
    raise exception 'clip % has no file yet', p_clip_id using errcode = 'HS409';
  end if;

  -- known codes only, deduplicated, fixed order
  checks_ := array(select k from unnest(public.submit_checks()) with ordinality t(k, n) where k = any(coalesce(p_checks, '{}')) order by n);
  if p_action = 'approve' and checks_ <> public.submit_checks() then
    raise exception 'approve needs all submission checks: %', array_to_string(public.submit_checks(), ', ') using errcode = '22023';
  end if;

  update public.clips
     set qc_status = target, rating = p_rating, remark = p_remark, reviewed_at = now(), checks = checks_,
         reject_code = case when p_action = 'reject' then p_reject_code else null end
   where id = c.id returning * into c;
  insert into public.events (entity, entity_id, hotel_id, kind, data)
  values ('clip', c.id::text, c.hotel_id, 'qc_action',
          jsonb_build_object('action', p_action, 'rating', p_rating, 'remark', p_remark, 'rejectCode', p_reject_code,
                             'checks', to_jsonb(checks_), 'version', c.version, 'user', uid::text));

  if p_action = 'approve' then
    job_id := public.check_hotel_complete(c.hotel_id);
  elsif p_action = 'needs_editing' then
    j := public._enqueue_job_core('revise_clip', 'cloud',
           jsonb_build_object('hotelId', c.hotel_id, 'clipId', c.id, 'remark', coalesce(nullif(p_remark, ''), 'needs editing')),
           'revise_clip:' || c.id);
    job_id := j.id;
  else
    job_id := public._web_replace_clip_reel_core(c.id, coalesce('qc_reject:' || nullif(p_reject_code, ''), 'qc_reject'));
  end if;
  select * into c from public.clips where id = c.id;
  return jsonb_build_object('clip', to_jsonb(c), 'enqueued_job_id', job_id);
end $$;
revoke all on function public.web_apply_qc_action(uuid, text, int, text, text, text[]) from public, anon;
grant execute on function public.web_apply_qc_action(uuid, text, int, text, text, text[]) to authenticated;

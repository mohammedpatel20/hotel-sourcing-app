-- P1.1 storage buckets (private) + realtime publication.
insert into storage.buckets (id, name, public)
values ('raw', 'raw', false), ('clips', 'clips', false), ('frames', 'frames', false)
on conflict (id) do nothing;

-- Authenticated (admin) can read; writes go through the service role (bypasses RLS).
create policy "hsa authenticated read" on storage.objects
  for select to authenticated using (bucket_id in ('raw', 'clips', 'frames'));

-- Realtime: FE subscribes to postgres_changes on these tables.
alter publication supabase_realtime add table public.hotels, public.clips, public.jobs, public.runners;

-- Where the hotel's Instagram account came from, shown next to it so a person can verify it at a glance:
-- 'website <url>' (link on the hotel's own website), 'search', 'import', 'you' (entered by hand).
alter table public.hotels add column if not exists ig_source text check (ig_source is null or length(ig_source) <= 300);

-- Review L9 (DB part): clips.poster_b64 holds only a bare base64 JPEG body (or null).
-- The pipeline stores the extension's `posterJpegB64` as is (bare base64, no `data:` prefix); the web app's
-- posterSrc() prepends `data:image/jpeg;base64,` itself. An empty string is allowed (an empty poster blob
-- encodes to '', posterSrc() renders nothing), so a cut never fails on its poster.

-- 1. Clean existing rows: strip a `data:image/jpeg;base64,` prefix, null anything else that is not base64.
update public.clips
   set poster_b64 = substr(poster_b64, length('data:image/jpeg;base64,') + 1)
 where poster_b64 like 'data:image/jpeg;base64,%';

update public.clips
   set poster_b64 = null
 where poster_b64 is not null
   and poster_b64 !~ '^([A-Za-z0-9+/]{4})*([A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$';

-- 2. Replace the length-only check with length + strict base64 charset/padding.
alter table public.clips drop constraint if exists clips_poster_b64_check;
alter table public.clips add constraint clips_poster_b64_check check (
  poster_b64 is null
  or (char_length(poster_b64) <= 60000
      and poster_b64 ~ '^([A-Za-z0-9+/]{4})*([A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$')
);

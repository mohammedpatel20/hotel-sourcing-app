-- Local dev seed for the browser app. NOT run by `supabase db reset`; applied by scripts/dev/web-seed.ts after it
-- creates the auth users (admin@local.test, sourcer1@local.test, sourcer2@local.test) through the auth admin API.
-- Idempotent: safe to re-run.

insert into public.profiles (user_id, display_name, role, active)
select u.id, x.display_name, x.role, true
  from auth.users u
  join (values ('admin@local.test',    'Admin',     'admin'),
               ('sourcer1@local.test', 'Sourcer 1', 'sourcer'),
               ('sourcer2@local.test', 'Sourcer 2', 'sourcer')) as x(email, display_name, role)
    on x.email = u.email
on conflict (user_id) do update
  set display_name = excluded.display_name, role = excluded.role, active = true;

insert into public.app_meta (id, min_ext_version, latest_ext_version, ext_download_url, min_app_version)
values (1, '0.1.0', '0.1.0', null, '0.1.0')
on conflict (id) do nothing;

-- Placeholder: the web app treats 'replay-mode' as "no live Claude calls" (VITE_LLM_MODE=replay).
insert into public.app_secrets (name, value)
values ('anthropic_api_key', 'replay-mode')
on conflict (name) do nothing;

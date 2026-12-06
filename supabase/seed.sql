-- Local seed (runs on `supabase db reset`). Admin user + first 10 hotels of data/hotels_batch1.csv.
-- No jobs are enqueued here; importing/starting a hotel enqueues find_account.

do $$
declare uid uuid := '00000000-0000-4000-8000-000000000001';
begin
  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, email_change, email_change_token_new, recovery_token)
  values (
    '00000000-0000-0000-0000-000000000000', uid, 'authenticated', 'authenticated',
    'admin@local.test', extensions.crypt('admin12345', extensions.gen_salt('bf')), now(),
    '{"provider":"email","providers":["email"]}', '{"role":"admin"}', now(), now(),
    '', '', '', '');

  insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  values (gen_random_uuid(), uid, uid::text,
          jsonb_build_object('sub', uid::text, 'email', 'admin@local.test', 'email_verified', true),
          'email', now(), now(), now());
end $$;

insert into public.hotels (portal_id, name, city, country) values
  ('H007', 'Mercure Grand Jebel Hafeet Al Ain Hotel', 'Al Ain', 'United Arab Emirates'),
  ('H009', 'Centara Korat', 'Nakhonratchasima', 'Thailand'),
  ('H012', 'Premier Hotel CABIN PRESIDENT Osaka', 'Osaka', 'Japan'),
  ('H018', 'Hotel Glam Milano', 'Milan', 'Italy'),
  ('H020', 'Hotel Mi Bencoolen', 'Singapore', 'Singapore'),
  ('H021', 'L7 HAEUNDAE by LOTTE HOTELS', 'Busan', 'South Korea'),
  ('H030', 'Barceló Sants', 'Barcelona', 'Spain'),
  ('H035', 'Hotel Central Continental', 'Interlaken', 'Switzerland'),
  ('H036', 'Essential by Dorint Interlaken', 'Interlaken', 'Switzerland'),
  ('H039', 'Village Hotel Bugis by Far East Hospitality', 'Singapore', 'Singapore');

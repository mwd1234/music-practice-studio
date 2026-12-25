-- Run with psql -X -f supabase/check-access.sql on an empty, disposable
-- PostgreSQL cluster. No Docker, Supabase account, or API keys are used.
-- These fixtures stand in for the Supabase schemas and session roles.
\set ON_ERROR_STOP on
begin;
set local plpgsql.check_asserts = on;
create role anon;
create role authenticated;
create schema auth;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable
  as $$ select current_setting('request.jwt.claim.sub', true)::uuid $$;
insert into auth.users (id) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

create schema storage;
create table storage.buckets (
  id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]
);
create table storage.objects (
  bucket_id text references storage.buckets(id), name text, primary key (bucket_id, name)
);
alter table storage.objects enable row level security;
grant usage on schema public, auth, storage to anon, authenticated;
grant select, insert, update, delete on storage.objects to anon, authenticated;
-- Simulate older projects where new tables received permissive grants.
alter default privileges in schema public grant all on tables to anon, authenticated;

\ir migrations/20261225074802_studio_accounts.sql

do $$
begin
  assert exists (select from storage.buckets where id = 'studio-scores' and not public
    and file_size_limit = 33554432 and allowed_mime_types = array['application/octet-stream']);
  assert not has_table_privilege('anon', 'public.studio_records', 'select, insert, update, delete');
  assert not has_table_privilege('authenticated', 'public.studio_records', 'delete, truncate');
  assert not has_column_privilege('authenticated', 'public.studio_records', 'owner_id', 'update');
end $$;

set local role authenticated;
set local request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
insert into public.studio_records (kind, record_id, data)
  select kind, 'shared-id', '{"owner":"A"}' from
  unnest(array['piece','history','fingering','folders','guitar','fifths']) as kind;
insert into storage.objects values
  ('studio-scores', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/00000000-0000-4000-8000-000000000001');

set local role anon;
do $$
begin
  assert not exists (select from storage.objects);
end $$;

set local role authenticated;
set local request.jwt.claim.sub = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
do $$
begin
  assert not exists (select from public.studio_records);
  assert not exists (select from storage.objects);
  update public.studio_records set data = '{}' where record_id = 'shared-id';
  assert not found;
  delete from storage.objects where bucket_id = 'studio-scores';
  assert not found;
  begin
    insert into public.studio_records (owner_id, kind, record_id, data)
      values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'history', 'other', '[]');
    raise exception 'Cross-account record insert succeeded';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into storage.objects values
      ('studio-scores', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/00000000-0000-4000-8000-000000000002');
    raise exception 'Cross-account file insert succeeded';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into storage.objects values ('studio-scores', auth.uid()::text || '/original.pdf');
    raise exception 'Non-opaque object name succeeded';
  exception when insufficient_privilege then null;
  end;
end $$;

insert into public.studio_records (kind, record_id, data) values ('piece','shared-id','{"owner":"B"}');
insert into storage.objects values
  ('studio-scores', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/00000000-0000-4000-8000-000000000001');
do $$
begin
  assert (select count(*) from public.studio_records) = 1;
  assert (select count(*) from storage.objects) = 1;
  update public.studio_records set revision = 2, data = '{"deleted":true}' where revision = 1;
  assert found;
  update public.studio_records set data = '{}' where revision = 1;
  assert not found;
  assert (select data = '{"deleted":true}' from public.studio_records);
  update storage.objects set name = name;
  assert not found;
  delete from storage.objects where bucket_id = 'studio-scores';
  assert found;
  assert not exists (select from storage.objects);
end $$;

set local request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
do $$
begin
  assert (select count(*) from public.studio_records where data = '{"owner":"A"}') = 6;
  assert (select count(*) from storage.objects) = 1;
end $$;
rollback;
\echo Studio database and storage policy checks passed

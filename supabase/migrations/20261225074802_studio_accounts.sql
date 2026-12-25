-- The same piece ID can exist in many accounts. File contents live in a
-- private bucket. Revisions let clients merge concurrent practice attempts.
create table public.studio_records (
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind text not null check (kind in ('piece', 'history', 'fingering', 'folders', 'guitar', 'fifths')),
  record_id text not null check (char_length(record_id) between 1 and 180),
  data jsonb not null,
  revision integer not null default 1 check (revision > 0),
  primary key (owner_id, kind, record_id)
);

alter table public.studio_records enable row level security;

-- A removal leaves a tombstone. Clients can change only a record's contents
-- and revision, never its identity or owner.
revoke all on public.studio_records from public, anon, authenticated;
grant select, insert, update (data, revision) on public.studio_records to authenticated;

create policy "Read my Studio records" on public.studio_records
  for select to authenticated
  using (owner_id = (select auth.uid()));

create policy "Create my Studio records" on public.studio_records
  for insert to authenticated
  with check (owner_id = (select auth.uid()));

create policy "Edit my Studio records" on public.studio_records
  for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

-- Each replacement gets a fresh opaque name. No object UPDATE policy is
-- granted. Only delete a previous object after committing the new pointer.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('studio-scores', 'studio-scores', false, 33554432, array['application/octet-stream']);

create policy "Upload my Studio scores" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'studio-scores'
    and split_part(name, '/', 1) = (select auth.uid()::text)
    and name ~ '^[^/]+/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  );

create policy "Read my Studio scores" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'studio-scores'
    and split_part(name, '/', 1) = (select auth.uid()::text)
  );

create policy "Remove my Studio scores" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'studio-scores'
    and split_part(name, '/', 1) = (select auth.uid()::text)
  );

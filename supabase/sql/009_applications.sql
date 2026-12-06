-- 009_applications.sql -- "Applications" feature: members request help with an
-- application, admin-appointed editors (per application type) claim it from a
-- shared queue (first claim wins), help on a Google Doc, then mark it done.
--
-- Written against the live dump of pg_policies / role_table_grants (2026-12-06).
-- Safe to re-run. Do NOT apply before the app code using it is deployed.
--
-- Authorization model
--   * RLS + column-level grants are the boundary. Members may INSERT and edit a
--     few columns while a row is 'Open'. Every state change (claim / release /
--     complete / cancel) goes through a SECURITY DEFINER RPC that sets the
--     transaction-local GUC connexus.app_rpc; a BEFORE UPDATE trigger rejects
--     changes to the guarded columns otherwise. service_role (checked via
--     auth.role(), not "no user") bypasses the guard so API routes can set
--     google_file_id / doc_url. If a claiming editor's profile is deleted the
--     request reopens (see the guard trigger).
--   * application_editors is written only by service-role API routes; clients
--     get SELECT only.
--   * profiles is readable by `authenticated` (profiles_select_authenticated,
--     qual true), so members can embed the claiming editor's name.

-- =========================================================================
-- Tables
-- =========================================================================
create table if not exists public.application_editors (
  id         uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  app_type   text not null
             check (app_type in ('internship','program','leadership','college','other')),
  -- null = national editor (sees every chapter)
  chapter_id uuid null references public.chapters(id) on delete cascade,
  granted_by uuid null,
  created_at timestamptz not null default now()
);

create unique index if not exists application_editors_unique
  on public.application_editors (
    profile_id, app_type,
    coalesce(chapter_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );
create index if not exists application_editors_profile_idx
  on public.application_editors (profile_id);

create table if not exists public.application_requests (
  id              uuid primary key default gen_random_uuid(),
  member_id       uuid not null references public.profiles(id) on delete cascade,
  chapter_id      uuid null references public.chapters(id),
  app_type        text not null
                  check (app_type in ('internship','program','leadership','college','other')),
  title           text not null check (char_length(title) between 1 and 200),
  application_url text null check (char_length(application_url) <= 2000
                                   and application_url ~* '^https?://'),
  deadline        date null,
  contact_email   text not null check (char_length(contact_email) between 3 and 320
                                       and contact_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  notes           text null check (char_length(notes) <= 4000),
  doc_source      text not null default 'own' check (doc_source in ('created','own')),
  doc_url         text null check (char_length(doc_url) <= 2000
                                   and doc_url ~* '^https?://'),
  google_file_id  text null check (char_length(google_file_id) <= 200),
  status          text not null default 'Open'
                  check (status in ('Open','Claimed','Done','Cancelled')),
  editor_id       uuid null references public.profiles(id) on delete set null,
  claimed_at      timestamptz null,
  completed_at    timestamptz null,
  created_at      timestamptz not null default now()
);

create index if not exists application_requests_queue_idx
  on public.application_requests (status, app_type, deadline);
create index if not exists application_requests_member_idx
  on public.application_requests (member_id);
create index if not exists application_requests_editor_idx
  on public.application_requests (editor_id);

alter table public.application_editors enable row level security;
alter table public.application_requests enable row level security;

-- =========================================================================
-- Grants. A column REVOKE cannot narrow a table-wide grant, so revoke the
-- table-wide privileges first, then grant column by column.
-- =========================================================================
revoke all on public.application_editors from public, anon, authenticated;
revoke all on public.application_requests from public, anon, authenticated;

-- service_role (API routes): explicit, not left to default privileges.
grant all on public.application_editors to service_role;
grant select, update on public.application_requests to service_role;

grant select on public.application_editors to authenticated;
grant select on public.application_requests to authenticated;
grant insert (member_id, app_type, title, application_url, deadline,
              contact_email, notes, doc_source, doc_url)
  on public.application_requests to authenticated;
grant update (title, application_url, deadline, contact_email, notes,
              doc_source, doc_url)
  on public.application_requests to authenticated;

-- =========================================================================
-- Helper: can the caller act as an editor for (type, chapter)?
-- Platform admins can. 'other' requests are open to any editor in scope,
-- whatever types they were appointed for. National editors (chapter_id null)
-- are in scope for every chapter.
-- =========================================================================
create or replace function public.can_edit_application(p_app_type text, p_chapter_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null and (
    exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin)
    or exists (
      select 1 from public.application_editors e
      where e.profile_id = auth.uid()
        and (e.chapter_id is null or e.chapter_id = p_chapter_id)
        and (p_app_type = 'other' or e.app_type = p_app_type)
    )
  );
$$;

revoke execute on function public.can_edit_application(text, uuid) from public, anon, authenticated;
grant execute on function public.can_edit_application(text, uuid) to authenticated;

-- =========================================================================
-- RLS policies
-- =========================================================================
drop policy if exists application_requests_select on public.application_requests;
create policy application_requests_select on public.application_requests
  for select to authenticated
  using (
    member_id = auth.uid()
    or editor_id = auth.uid()
    or exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin)
    or (status = 'Open' and public.can_edit_application(app_type, chapter_id))
  );

drop policy if exists application_requests_insert on public.application_requests;
create policy application_requests_insert on public.application_requests
  for insert to authenticated
  with check (member_id = auth.uid());

drop policy if exists application_requests_update_own on public.application_requests;
create policy application_requests_update_own on public.application_requests
  for update to authenticated
  using (member_id = auth.uid() and status = 'Open')
  with check (member_id = auth.uid() and status = 'Open');

drop policy if exists application_editors_select on public.application_editors;
create policy application_editors_select on public.application_editors
  for select to authenticated
  using (
    profile_id = auth.uid()
    or exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin)
    or exists (
      select 1 from public.profiles p
      where p.id = auth.uid()
        and p.chapter_role = 'chapter_admin'
        and p.chapter_id is not null
        and p.chapter_id = application_editors.chapter_id
    )
  );

-- =========================================================================
-- Triggers
-- =========================================================================
create or replace function public.application_requests_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null then
    new.member_id := auth.uid();
    new.status := 'Open';
    new.editor_id := null;
    new.claimed_at := null;
    new.completed_at := null;
    new.google_file_id := null;
    select p.chapter_id into new.chapter_id from public.profiles p where p.id = auth.uid();
  end if;
  return new;
end;
$$;

revoke execute on function public.application_requests_before_insert() from public, anon, authenticated;

drop trigger if exists application_requests_before_insert on public.application_requests;
create trigger application_requests_before_insert
  before insert on public.application_requests
  for each row execute function public.application_requests_before_insert();

create or replace function public.application_requests_guard_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- The RPCs below set this transaction-local flag.
  if coalesce(current_setting('connexus.app_rpc', true), '') = 'on' then
    return new;
  end if;
  -- The claiming editor's profile was deleted (FK ON DELETE SET NULL changed
  -- only editor_id). The cascade runs under whatever session deleted the user,
  -- so it is recognised by shape, not by role. Reopen the request so it is
  -- not stuck 'Claimed' with nobody able to move it. Clients cannot produce
  -- this shape: editor_id is not in their UPDATE grant.
  if old.status = 'Claimed' and old.editor_id is not null
     and new.editor_id is null
     and new.status = old.status
     and new.claimed_at is not distinct from old.claimed_at then
    new.status := 'Open';
    new.claimed_at := null;
    return new;
  end if;
  -- API routes (service role) may change anything. Checked by JWT role, not
  -- by "no user", so a null-sub caller gets no bypass.
  if auth.role() = 'service_role' then
    return new;
  end if;
  if new.status is distinct from old.status
     or new.editor_id is distinct from old.editor_id
     or new.member_id is distinct from old.member_id
     or new.chapter_id is distinct from old.chapter_id
     or new.claimed_at is distinct from old.claimed_at
     or new.completed_at is distinct from old.completed_at then
    raise exception 'status, editor, owner, chapter and claim timestamps can only change through the application RPCs';
  end if;
  return new;
end;
$$;

revoke execute on function public.application_requests_guard_update() from public, anon, authenticated;

drop trigger if exists application_requests_guard_update on public.application_requests;
create trigger application_requests_guard_update
  before update on public.application_requests
  for each row execute function public.application_requests_guard_update();

-- =========================================================================
-- RPCs (the only path for state changes)
-- =========================================================================
create or replace function public.claim_application(p_id uuid)
returns public.application_requests
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.application_requests;
begin
  if auth.uid() is null then
    raise exception 'Not signed in';
  end if;
  select * into r from public.application_requests where id = p_id;
  if not found then
    raise exception 'Application not found';
  end if;
  if r.member_id = auth.uid() then
    raise exception 'You cannot claim your own application';
  end if;
  if not public.can_edit_application(r.app_type, r.chapter_id) then
    raise exception 'You are not an editor for this application';
  end if;
  perform set_config('connexus.app_rpc', 'on', true);
  update public.application_requests
     set status = 'Claimed', editor_id = auth.uid(), claimed_at = now()
   where id = p_id and status = 'Open'
   returning * into r;
  if not found then
    raise exception 'This application was already claimed';
  end if;
  -- Don't leave the bypass on for the rest of the transaction.
  perform set_config('connexus.app_rpc', 'off', true);
  return r;
end;
$$;

create or replace function public.complete_application(p_id uuid)
returns public.application_requests
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.application_requests;
begin
  if auth.uid() is null then
    raise exception 'Not signed in';
  end if;
  perform set_config('connexus.app_rpc', 'on', true);
  update public.application_requests
     set status = 'Done', completed_at = now()
   where id = p_id and editor_id = auth.uid() and status = 'Claimed'
   returning * into r;
  if not found then
    raise exception 'Only the claiming editor can complete a claimed application';
  end if;
  -- Don't leave the bypass on for the rest of the transaction.
  perform set_config('connexus.app_rpc', 'off', true);
  return r;
end;
$$;

create or replace function public.cancel_application(p_id uuid)
returns public.application_requests
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.application_requests;
begin
  if auth.uid() is null then
    raise exception 'Not signed in';
  end if;
  perform set_config('connexus.app_rpc', 'on', true);
  update public.application_requests
     set status = 'Cancelled'
   where id = p_id and member_id = auth.uid() and status in ('Open','Claimed')
   returning * into r;
  if not found then
    raise exception 'Only the owner can cancel an open or claimed application';
  end if;
  -- Don't leave the bypass on for the rest of the transaction.
  perform set_config('connexus.app_rpc', 'off', true);
  return r;
end;
$$;

create or replace function public.release_application(p_id uuid)
returns public.application_requests
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.application_requests;
begin
  if auth.uid() is null then
    raise exception 'Not signed in';
  end if;
  perform set_config('connexus.app_rpc', 'on', true);
  update public.application_requests
     set status = 'Open', editor_id = null, claimed_at = null
   where id = p_id and status = 'Claimed'
     and (editor_id = auth.uid()
          or exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin))
   returning * into r;
  if not found then
    raise exception 'Only the claiming editor or a platform admin can release a claimed application';
  end if;
  -- Don't leave the bypass on for the rest of the transaction.
  perform set_config('connexus.app_rpc', 'off', true);
  return r;
end;
$$;

-- Name PUBLIC explicitly: EXECUTE defaults to PUBLIC, which anon inherits.
revoke execute on function public.claim_application(uuid) from public, anon, authenticated;
revoke execute on function public.complete_application(uuid) from public, anon, authenticated;
revoke execute on function public.cancel_application(uuid) from public, anon, authenticated;
revoke execute on function public.release_application(uuid) from public, anon, authenticated;
grant execute on function public.claim_application(uuid) to authenticated;
grant execute on function public.complete_application(uuid) to authenticated;
grant execute on function public.cancel_application(uuid) to authenticated;
grant execute on function public.release_application(uuid) to authenticated;

-- =========================================================================
-- Realtime: members watch their request's status live.
-- =========================================================================
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'application_requests'
  ) then
    alter publication supabase_realtime add table public.application_requests;
  end if;
end $$;

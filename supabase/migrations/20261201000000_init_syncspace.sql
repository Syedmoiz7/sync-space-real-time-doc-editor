-- SyncSpace schema: documents, sharing, row level security, and realtime channel authorization.

-- =========================================================================
-- Tables
-- =========================================================================

create table public.documents (
  id uuid primary key default gen_random_uuid(),
  title text not null default 'Untitled document' check (char_length(title) <= 200),
  content text not null default '',
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index documents_owner_id_idx on public.documents (owner_id);

create table public.document_members (
  document_id uuid not null references public.documents (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null default 'editor' check (role in ('viewer', 'editor')),
  created_at timestamptz not null default now(),
  primary key (document_id, user_id)
);

create index document_members_user_id_idx on public.document_members (user_id);

-- Keeps updated_at fresh and makes owner_id / created_at immutable, so an editor
-- cannot take ownership of a shared document through an UPDATE.
create function public.documents_before_update()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.updated_at := now();
  new.owner_id := old.owner_id;
  new.created_at := old.created_at;
  return new;
end;
$$;

create trigger documents_before_update
  before update on public.documents
  for each row execute function public.documents_before_update();

-- =========================================================================
-- Access helpers
-- =========================================================================
-- documents policies need to look at document_members and vice versa. Querying
-- each other directly from policies causes infinite RLS recursion, so the checks
-- live in SECURITY DEFINER functions in a schema that is not exposed to the API.

create schema if not exists private;
grant usage on schema private to authenticated;

create function private.is_document_owner(p_document_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.documents d
    where d.id = p_document_id and d.owner_id = (select auth.uid())
  );
$$;

create function private.can_read_document(p_document_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.documents d
    where d.id = p_document_id and d.owner_id = (select auth.uid())
  ) or exists (
    select 1 from public.document_members m
    where m.document_id = p_document_id and m.user_id = (select auth.uid())
  );
$$;

create function private.can_edit_document(p_document_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.documents d
    where d.id = p_document_id and d.owner_id = (select auth.uid())
  ) or exists (
    select 1 from public.document_members m
    where m.document_id = p_document_id
      and m.user_id = (select auth.uid())
      and m.role = 'editor'
  );
$$;

-- Realtime topics are named "document:<uuid>". Returns null for anything else
-- so a malformed topic cannot raise a cast error inside a policy.
create function private.document_id_from_topic(p_topic text)
returns uuid
language sql
immutable
set search_path = ''
as $$
  select case
    when p_topic ~ '^document:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
      then substring(p_topic from 10)::uuid
    else null
  end;
$$;

revoke execute on all functions in schema private from public, anon;
grant execute on all functions in schema private to authenticated;

-- =========================================================================
-- Row level security: documents
-- =========================================================================

alter table public.documents enable row level security;

revoke all on public.documents from anon;
grant select, insert, update, delete on public.documents to authenticated;

create policy "Owners and members can read documents"
  on public.documents for select
  to authenticated
  using (owner_id = (select auth.uid()) or private.can_read_document(id));

create policy "Users can create their own documents"
  on public.documents for insert
  to authenticated
  with check (owner_id = (select auth.uid()));

create policy "Owners and editors can update documents"
  on public.documents for update
  to authenticated
  using (private.can_edit_document(id))
  with check (private.can_edit_document(id));

create policy "Owners can delete documents"
  on public.documents for delete
  to authenticated
  using (owner_id = (select auth.uid()));

-- =========================================================================
-- Row level security: document_members
-- =========================================================================
-- Rows are added through share_document() below, which looks up the user by email.

alter table public.document_members enable row level security;

revoke all on public.document_members from anon;
grant select, delete on public.document_members to authenticated;

create policy "Members see their own memberships, owners see all"
  on public.document_members for select
  to authenticated
  using (user_id = (select auth.uid()) or private.is_document_owner(document_id));

create policy "Owners can remove members, members can leave"
  on public.document_members for delete
  to authenticated
  using (user_id = (select auth.uid()) or private.is_document_owner(document_id));

-- =========================================================================
-- Sharing RPCs
-- =========================================================================
-- SECURITY DEFINER is needed to resolve an email in auth.users, which clients
-- cannot read. Each function checks ownership against auth.uid() itself.

create function public.share_document(
  p_document_id uuid,
  p_email text,
  p_role text default 'editor'
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid;
begin
  if not private.is_document_owner(p_document_id) then
    raise exception 'Only the document owner can share it' using errcode = '42501';
  end if;

  if p_role not in ('viewer', 'editor') then
    raise exception 'Invalid role: %', p_role using errcode = '22023';
  end if;

  select u.id into v_user_id
  from auth.users u
  where lower(u.email) = lower(trim(p_email));

  if v_user_id is null then
    raise exception 'No user found with that email' using errcode = 'P0002';
  end if;

  if v_user_id = (select auth.uid()) then
    raise exception 'You already own this document' using errcode = '22023';
  end if;

  insert into public.document_members (document_id, user_id, role)
  values (p_document_id, v_user_id, p_role)
  on conflict (document_id, user_id) do update set role = excluded.role;
end;
$$;

create function public.list_document_members(p_document_id uuid)
returns table (user_id uuid, email text, role text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.can_read_document(p_document_id) then
    raise exception 'Document not found' using errcode = '42501';
  end if;

  return query
    select m.user_id, u.email::text, m.role
    from public.document_members m
    join auth.users u on u.id = m.user_id
    where m.document_id = p_document_id
    order by m.created_at;
end;
$$;

revoke execute on function public.share_document(uuid, text, text) from public, anon;
grant execute on function public.share_document(uuid, text, text) to authenticated;

revoke execute on function public.list_document_members(uuid) from public, anon;
grant execute on function public.list_document_members(uuid) to authenticated;

-- =========================================================================
-- Realtime authorization (private channels "document:<uuid>")
-- =========================================================================
-- Anyone who can read the document may receive edits and see presence.
-- Only owners and editors may broadcast edits. Readers may still announce
-- their own presence.

create policy "Document readers can receive broadcast and presence"
  on realtime.messages for select
  to authenticated
  using (
    realtime.messages.extension in ('broadcast', 'presence')
    and private.can_read_document(private.document_id_from_topic((select realtime.topic())))
  );

create policy "Document editors can broadcast"
  on realtime.messages for insert
  to authenticated
  with check (
    realtime.messages.extension = 'broadcast'
    and private.can_edit_document(private.document_id_from_topic((select realtime.topic())))
  );

create policy "Document readers can track presence"
  on realtime.messages for insert
  to authenticated
  with check (
    realtime.messages.extension = 'presence'
    and private.can_read_document(private.document_id_from_topic((select realtime.topic())))
  );

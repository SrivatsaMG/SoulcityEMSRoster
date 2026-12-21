-- Safe, additive migration for assigning app access roles to Discord users.
-- Does not modify or delete roster records.

create table if not exists public.access_roles (
  id text primary key,
  name text not null unique,
  permissions jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.access_permissions
  add column if not exists role_ids text[] not null default '{}',
  add column if not exists manage_access boolean not null default false,
  add column if not exists manage_requests boolean not null default false;

alter table public.access_roles enable row level security;
revoke all on public.access_roles from anon, authenticated;
grant all on public.access_roles to service_role;

alter table public.access_permissions enable row level security;
revoke all on public.access_permissions from anon, authenticated;
grant all on public.access_permissions to service_role;

-- Keep existing LOA requests while adding the identity/role and request type fields.
alter table public.loa_requests
  add column if not exists applicant_rank text not null default '',
  add column if not exists request_type text not null default 'loa';

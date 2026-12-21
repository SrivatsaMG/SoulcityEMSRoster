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
  add column if not exists role_ids text[] not null default '{}';

alter table public.access_roles enable row level security;
revoke all on public.access_roles from anon, authenticated;
grant all on public.access_roles to service_role;

alter table public.access_permissions enable row level security;
revoke all on public.access_permissions from anon, authenticated;
grant all on public.access_permissions to service_role;

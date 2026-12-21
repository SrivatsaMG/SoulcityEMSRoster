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

create table if not exists public.access_audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_discord_id text not null,
  actor_name text not null default '',
  action text not null,
  target_type text not null,
  target_id text not null,
  target_name text not null default '',
  before_state jsonb,
  after_state jsonb,
  created_at timestamptz not null default now()
);

alter table public.access_audit_logs enable row level security;
revoke all on public.access_audit_logs from anon, authenticated;
grant all on public.access_audit_logs to service_role;
create index if not exists access_audit_logs_created_at_idx
  on public.access_audit_logs (created_at desc);

-- Allow departments to be configured without deleting existing roster entries.
alter table public.roster_members
  drop constraint if exists roster_members_department_check;
alter table public.roster_members
  drop constraint if exists roster_members_status_check;

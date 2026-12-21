create table if not exists public.roster_members (
  id text primary key,
  name text not null,
  department text not null check (department in ('EMS', 'Medical Command')),
  rank text not null,
  rank_order integer not null check (rank_order between 1 and 99),
  assignment text not null,
  unit_id text not null,
  status text not null,
  shift text not null,
  certifications text[] not null default '{}',
  joined_at date not null,
  discord_id text not null default '',
  notes text not null default '' check (char_length(notes) <= 500)
);

-- Remove the retired Fire & Rescue department and prevent it from being added again.
delete from public.roster_members where department = 'Fire & Rescue';
alter table public.roster_members
  drop constraint if exists roster_members_department_check;
alter table public.roster_members
  add constraint roster_members_department_check
  check (department in ('EMS', 'Medical Command'));

alter table public.roster_members enable row level security;
revoke all on public.roster_members from anon, authenticated;
grant all on public.roster_members to service_role;

create index if not exists roster_members_rank_order_idx
  on public.roster_members (rank_order, name);

create table if not exists public.access_permissions (
  discord_id text primary key,
  display_name text not null default '',
  manage_access boolean not null default false,
  manage_requests boolean not null default false,
  edit_roster boolean not null default false,
  delete_roster boolean not null default false,
  manage_staff_roles boolean not null default false,
  manage_roster_layout boolean not null default false,
  sync_google_sheet boolean not null default false,
  view_internal_notes boolean not null default false
);

alter table public.access_permissions
  add column if not exists manage_roster_layout boolean not null default false;
alter table public.access_permissions
  add column if not exists manage_access boolean not null default false,
  add column if not exists manage_requests boolean not null default false;

alter table public.access_permissions enable row level security;
revoke all on public.access_permissions from anon, authenticated;
grant all on public.access_permissions to service_role;

create table if not exists public.site_preferences (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.site_preferences enable row level security;
revoke all on public.site_preferences from anon, authenticated;
grant all on public.site_preferences to service_role;

create table if not exists public.access_roles (
  id text primary key,
  name text not null unique,
  permissions jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.access_roles enable row level security;
revoke all on public.access_roles from anon, authenticated;
grant all on public.access_roles to service_role;

alter table public.access_permissions
  add column if not exists role_ids text[] not null default '{}';

create table if not exists public.loa_requests (
  id uuid primary key default gen_random_uuid(),
  discord_id text not null,
  applicant_name text not null,
  applicant_rank text not null default '',
  roster_member_id text,
  request_type text not null default 'loa' check (request_type in ('loa', 'resignation')),
  reason text not null,
  start_date date not null,
  end_date date not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  reviewer_discord_id text,
  reviewer_name text,
  decision_note text not null default '',
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  check (end_date >= start_date)
);

alter table public.loa_requests
  add column if not exists applicant_rank text not null default '',
  add column if not exists request_type text not null default 'loa';

alter table public.loa_requests enable row level security;
revoke all on public.loa_requests from anon, authenticated;
grant all on public.loa_requests to service_role;

create index if not exists loa_requests_status_created_idx
  on public.loa_requests (status, created_at desc);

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

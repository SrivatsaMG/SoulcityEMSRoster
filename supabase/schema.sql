create table if not exists public.roster_members (
  id text primary key,
  name text not null,
  department text not null,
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

alter table public.roster_members
  drop constraint if exists roster_members_department_check;
alter table public.roster_members
  drop constraint if exists roster_members_status_check;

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
  end_date date,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'ended', 'reinitiated')),
  reviewer_discord_id text,
  reviewer_name text,
  roster_status_before_loa text,
  ended_at timestamptz,
  end_reminder_sent_at timestamptz,
  ended_notification_sent_at timestamptz,
  roster_status_restored_at timestamptz,
  extension_status text,
  extension_requested_end_date date,
  extension_reason text not null default '',
  extension_requested_by text,
  extension_requested_by_name text not null default '',
  extension_requested_at timestamptz,
  extension_reviewer_discord_id text,
  extension_reviewer_name text,
  extension_decision_note text not null default '',
  extension_decided_at timestamptz,
  decision_note text not null default '',
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  constraint loa_requests_date_range_check
    check (
      (request_type = 'resignation' and end_date is null)
      or (request_type = 'loa' and end_date is not null and end_date >= start_date)
    )
);

alter table public.loa_requests
  add column if not exists applicant_rank text not null default '',
  add column if not exists request_type text not null default 'loa',
  add column if not exists roster_status_before_loa text,
  add column if not exists ended_at timestamptz,
  add column if not exists end_reminder_sent_at timestamptz,
  add column if not exists ended_notification_sent_at timestamptz,
  add column if not exists roster_status_restored_at timestamptz,
  add column if not exists extension_status text,
  add column if not exists extension_requested_end_date date,
  add column if not exists extension_reason text not null default '',
  add column if not exists extension_requested_by text,
  add column if not exists extension_requested_by_name text not null default '',
  add column if not exists extension_requested_at timestamptz,
  add column if not exists extension_reviewer_discord_id text,
  add column if not exists extension_reviewer_name text,
  add column if not exists extension_decision_note text not null default '',
  add column if not exists extension_decided_at timestamptz;

alter table public.loa_requests alter column end_date drop not null;
update public.loa_requests set end_date = null where request_type = 'resignation';
alter table public.loa_requests drop constraint if exists loa_requests_status_check;
alter table public.loa_requests
  add constraint loa_requests_status_check
  check (status in ('pending', 'approved', 'rejected', 'ended', 'reinitiated'));
alter table public.loa_requests drop constraint if exists loa_requests_check;
alter table public.loa_requests drop constraint if exists loa_requests_date_range_check;
alter table public.loa_requests
  add constraint loa_requests_date_range_check
  check (
    (request_type = 'resignation' and end_date is null)
    or (request_type = 'loa' and end_date is not null and end_date >= start_date)
  );

alter table public.loa_requests enable row level security;
revoke all on public.loa_requests from anon, authenticated;
grant all on public.loa_requests to service_role;

create index if not exists loa_requests_status_created_idx
  on public.loa_requests (status, created_at desc);
create index if not exists loa_requests_active_end_date_idx
  on public.loa_requests (end_date)
  where request_type = 'loa' and status = 'approved';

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

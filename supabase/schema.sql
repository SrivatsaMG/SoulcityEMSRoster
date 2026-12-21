create table if not exists public.roster_members (
  id text primary key,
  name text not null,
  department text not null check (department in ('EMS', 'Medical Command')),
  rank text not null,
  rank_order integer not null check (rank_order between 1 and 99),
  assignment text not null,
  unit_id text not null,
  status text not null check (status in ('Active', 'Reserve', 'LOA')),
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

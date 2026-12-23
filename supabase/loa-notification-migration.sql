alter table public.loa_requests
  add column if not exists end_reminder_sent_at timestamptz,
  add column if not exists ended_notification_sent_at timestamptz,
  add column if not exists roster_status_restored_at timestamptz,
  add column if not exists extension_status text,
  add column if not exists extension_requested_end_date date,
  add column if not exists extension_requested_by text,
  add column if not exists extension_requested_by_name text not null default '',
  add column if not exists extension_requested_at timestamptz,
  add column if not exists extension_reviewer_discord_id text,
  add column if not exists extension_reviewer_name text,
  add column if not exists extension_decision_note text not null default '',
  add column if not exists extension_decided_at timestamptz;

update public.loa_requests
set ended_notification_sent_at = coalesce(ended_at, now()),
    roster_status_restored_at = coalesce(ended_at, now())
where request_type = 'loa'
  and status = 'ended'
  and (ended_notification_sent_at is null or roster_status_restored_at is null);

create index if not exists loa_requests_active_end_date_idx
  on public.loa_requests (end_date)
  where request_type = 'loa' and status = 'approved';

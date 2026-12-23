alter table public.loa_requests
  add column if not exists end_reminder_sent_at timestamptz,
  add column if not exists ended_notification_sent_at timestamptz,
  add column if not exists roster_status_restored_at timestamptz;

update public.loa_requests
set ended_notification_sent_at = coalesce(ended_at, now()),
    roster_status_restored_at = coalesce(ended_at, now())
where request_type = 'loa'
  and status = 'ended'
  and (ended_notification_sent_at is null or roster_status_restored_at is null);

create index if not exists loa_requests_active_end_date_idx
  on public.loa_requests (end_date)
  where request_type = 'loa' and status = 'approved';

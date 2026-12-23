-- Adds manual LOA ending, status restoration, and one-date resignation support.
alter table public.loa_requests
  add column if not exists request_type text not null default 'loa',
  add column if not exists roster_status_before_loa text,
  add column if not exists ended_at timestamptz;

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

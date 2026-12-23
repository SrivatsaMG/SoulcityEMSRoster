alter table public.loa_requests
  drop constraint if exists loa_requests_status_check;

alter table public.loa_requests
  add constraint loa_requests_status_check
  check (status in ('pending', 'approved', 'rejected', 'ended', 'reinitiated'));

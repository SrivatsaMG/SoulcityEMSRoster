alter table public.loa_requests
  add column if not exists extension_reason text not null default '';

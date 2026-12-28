alter table public.link_reports
  add column if not exists status text not null default 'pending',
  add column if not exists resolved_at timestamptz,
  add column if not exists resolution_note text not null default '';

update public.link_reports
set status = 'pending'
where status is null;

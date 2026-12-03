-- Customizable title shown on the Admin Dashboard hero.
alter table public.app_settings
  add column if not exists management_dashboard_title text;

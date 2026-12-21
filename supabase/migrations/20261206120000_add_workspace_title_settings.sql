-- Add configurable workspace title fields used by Settings/Admin pages.
-- Safe to run multiple times.

alter table public.app_settings
  add column if not exists management_dashboard_title text,
  add column if not exists loan_portfolio_title text;

notify pgrst, 'reload schema';

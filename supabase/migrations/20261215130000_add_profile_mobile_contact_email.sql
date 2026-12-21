alter table public.profiles add column if not exists mobile text;
alter table public.profiles add column if not exists contact_email text;

notify pgrst, 'reload schema';

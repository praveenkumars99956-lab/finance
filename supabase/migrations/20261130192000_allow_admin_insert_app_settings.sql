do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'app_settings'
      and policyname = 'Admins can insert app settings'
  ) then
    create policy "Admins can insert app settings"
      on public.app_settings
      for insert
      to authenticated
      with check (current_user_role() = 'admin'::text);
  end if;
end $$;

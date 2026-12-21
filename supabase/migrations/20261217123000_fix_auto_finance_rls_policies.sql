-- Fix Auto Finance RLS policies to be compatible with workspaces where
-- current_user_role() may be unavailable/null in app context.
-- Additive/safe: only adjusts policies on new auto_* tables.

begin;

do $$
declare
  t text;
  has_role_fn boolean;
  has_ws_fn boolean;
  tables text[] := array[
    'auto_vehicles','auto_hypothecation_records','auto_ltv_evaluations',
    'auto_depreciation_profiles','auto_depreciation_entries','auto_repayment_terms',
    'auto_penalty_rules','auto_penalty_ledger','auto_noc_requests',
    'auto_insurance_policies','auto_insurance_alerts','auto_recovery_cases','auto_recovery_events'
  ];
begin
  has_role_fn := exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'current_user_role'
  );
  has_ws_fn := exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'finance_current_workspace_id'
  );

  foreach t in array tables loop
    execute format('drop policy if exists %I on public.%I', t || '_workspace_select', t);
    execute format('drop policy if exists %I on public.%I', t || '_workspace_insert', t);
    execute format('drop policy if exists %I on public.%I', t || '_workspace_update', t);
    execute format('drop policy if exists %I on public.%I', t || '_workspace_delete', t);

    -- Workspace boundary (primary). Role check is best-effort when helper exists.
    execute format($p$
      create policy %I on public.%I
      for select to authenticated
      using (
        (
          %s
        )
        and (
          %s
        )
      )
    $p$,
      t || '_workspace_select', t,
      case when has_ws_fn then
        'workspace_id = coalesce(public.finance_current_workspace_id(), ''00000000-0000-4000-8000-000000000001''::uuid)'
      else
        'workspace_id is not null'
      end,
      case when has_role_fn then
        'coalesce(public.current_user_role(), '''') in (''admin'',''agent'') or exists (select 1 from public.profiles p where p.id = auth.uid() and p.role in (''admin'',''agent''))'
      else
        'exists (select 1 from public.profiles p where p.id = auth.uid() and p.role in (''admin'',''agent''))'
      end
    );

    execute format($p$
      create policy %I on public.%I
      for insert to authenticated
      with check (
        (
          %s
        )
        and (
          %s
        )
      )
    $p$,
      t || '_workspace_insert', t,
      case when has_ws_fn then
        'workspace_id = coalesce(public.finance_current_workspace_id(), ''00000000-0000-4000-8000-000000000001''::uuid)'
      else
        'workspace_id is not null'
      end,
      case when has_role_fn then
        'coalesce(public.current_user_role(), '''') = ''admin'' or exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = ''admin'')'
      else
        'exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = ''admin'')'
      end
    );

    execute format($p$
      create policy %I on public.%I
      for update to authenticated
      using (
        (
          %s
        )
        and (
          %s
        )
      )
      with check (
        (
          %s
        )
        and (
          %s
        )
      )
    $p$,
      t || '_workspace_update', t,
      case when has_ws_fn then
        'workspace_id = coalesce(public.finance_current_workspace_id(), ''00000000-0000-4000-8000-000000000001''::uuid)'
      else
        'workspace_id is not null'
      end,
      case when has_role_fn then
        'coalesce(public.current_user_role(), '''') = ''admin'' or exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = ''admin'')'
      else
        'exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = ''admin'')'
      end,
      case when has_ws_fn then
        'workspace_id = coalesce(public.finance_current_workspace_id(), ''00000000-0000-4000-8000-000000000001''::uuid)'
      else
        'workspace_id is not null'
      end,
      case when has_role_fn then
        'coalesce(public.current_user_role(), '''') = ''admin'' or exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = ''admin'')'
      else
        'exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = ''admin'')'
      end
    );

    execute format($p$
      create policy %I on public.%I
      for delete to authenticated
      using (
        (
          %s
        )
        and (
          %s
        )
      )
    $p$,
      t || '_workspace_delete', t,
      case when has_ws_fn then
        'workspace_id = coalesce(public.finance_current_workspace_id(), ''00000000-0000-4000-8000-000000000001''::uuid)'
      else
        'workspace_id is not null'
      end,
      case when has_role_fn then
        'coalesce(public.current_user_role(), '''') = ''admin'' or exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = ''admin'')'
      else
        'exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = ''admin'')'
      end
    );
  end loop;
end $$;

notify pgrst, 'reload schema';

commit;

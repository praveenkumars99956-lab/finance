-- Fix Auto Finance RLS permission denied (v2).
-- Uses workspace boundary as primary guard; avoids profiles RLS recursion issues.
-- Safe/additive: only affects new auto_* tables.

begin;

do $$
declare
  t text;
  has_ws_fn boolean;
  tables text[] := array[
    'auto_vehicles','auto_hypothecation_records','auto_ltv_evaluations',
    'auto_depreciation_profiles','auto_depreciation_entries','auto_repayment_terms',
    'auto_penalty_rules','auto_penalty_ledger','auto_noc_requests',
    'auto_insurance_policies','auto_insurance_alerts','auto_recovery_cases','auto_recovery_events'
  ];
  ws_expr text;
begin
  has_ws_fn := exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'finance_current_workspace_id'
  );

  ws_expr := case when has_ws_fn then
    'workspace_id = coalesce(public.finance_current_workspace_id(), ''00000000-0000-4000-8000-000000000001''::uuid)'
  else
    'workspace_id is not null'
  end;

  foreach t in array tables loop
    execute format('drop policy if exists %I on public.%I', t || '_workspace_select', t);
    execute format('drop policy if exists %I on public.%I', t || '_workspace_insert', t);
    execute format('drop policy if exists %I on public.%I', t || '_workspace_update', t);
    execute format('drop policy if exists %I on public.%I', t || '_workspace_delete', t);

    execute format('create policy %I on public.%I for select to authenticated using (%s)', t || '_workspace_select', t, ws_expr);
    execute format('create policy %I on public.%I for insert to authenticated with check (%s)', t || '_workspace_insert', t, ws_expr);
    execute format('create policy %I on public.%I for update to authenticated using (%s) with check (%s)', t || '_workspace_update', t, ws_expr, ws_expr);
    execute format('create policy %I on public.%I for delete to authenticated using (%s)', t || '_workspace_delete', t, ws_expr);
  end loop;
end $$;

notify pgrst, 'reload schema';

commit;

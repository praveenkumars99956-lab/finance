-- Grant table privileges for Auto Finance module tables.
-- Fixes: "permission denied for table auto_vehicles" (GRANT missing).

begin;

grant select, insert, update, delete on table public.auto_vehicles to authenticated;
grant select, insert, update, delete on table public.auto_hypothecation_records to authenticated;
grant select, insert, update, delete on table public.auto_ltv_evaluations to authenticated;
grant select, insert, update, delete on table public.auto_depreciation_profiles to authenticated;
grant select, insert, update, delete on table public.auto_depreciation_entries to authenticated;
grant select, insert, update, delete on table public.auto_repayment_terms to authenticated;
grant select, insert, update, delete on table public.auto_penalty_rules to authenticated;
grant select, insert, update, delete on table public.auto_penalty_ledger to authenticated;
grant select, insert, update, delete on table public.auto_noc_requests to authenticated;
grant select, insert, update, delete on table public.auto_insurance_policies to authenticated;
grant select, insert, update, delete on table public.auto_insurance_alerts to authenticated;
grant select, insert, update, delete on table public.auto_recovery_cases to authenticated;
grant select, insert, update, delete on table public.auto_recovery_events to authenticated;

-- sequences for identity columns
grant usage, select on all sequences in schema public to authenticated;

notify pgrst, 'reload schema';

commit;

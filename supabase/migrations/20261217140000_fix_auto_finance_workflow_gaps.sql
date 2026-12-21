-- Close Auto Finance workflow gaps (module-owned objects only).
-- Relaxes module FK nullability for vehicles without a finance record, grants
-- identity-sequence access for later tables, and scopes document storage to
-- the current workspace path.

begin;

-- Vehicles can be tracked before a finance record exists.
alter table public.auto_repayment_terms alter column finance_record_id drop not null;
alter table public.auto_penalty_ledger alter column finance_record_id drop not null;

-- Identity columns need sequence privileges for PostgREST inserts.
do $$
declare
  t text;
  seq text;
  tables text[] := array[
    'auto_vehicles','auto_hypothecation_records','auto_ltv_evaluations',
    'auto_depreciation_profiles','auto_depreciation_entries','auto_repayment_terms',
    'auto_repayment_installments','auto_penalty_rules','auto_penalty_ledger',
    'auto_noc_requests','auto_insurance_policies','auto_insurance_alerts',
    'auto_recovery_cases','auto_recovery_events','auto_verification_documents',
    'auto_commission_loans','auto_cease_penalty_links','auto_endorsement_history'
  ];
begin
  foreach t in array tables loop
    seq := pg_get_serial_sequence('public.' || t, 'id');
    if seq is not null then
      execute format('grant usage, select on sequence %s to authenticated', seq::regclass);
    end if;
  end loop;
end $$;

-- Faster vehicle/finance-scoped penalty lookups.
create index if not exists auto_penalty_ledger_vehicle_idx on public.auto_penalty_ledger (vehicle_id);
create index if not exists auto_penalty_ledger_finance_idx on public.auto_penalty_ledger (finance_record_id);

-- Private document bucket: files must live under <workspace_id>/<vehicle_id>/...
drop policy if exists "Auto finance docs read" on storage.objects;
create policy "Auto finance docs read"
on storage.objects for select to authenticated
using (
  bucket_id = 'auto-finance-documents'
  and (storage.foldername(name))[1] =
      coalesce(public.finance_current_workspace_id(), '00000000-0000-4000-8000-000000000001'::uuid)::text
);

drop policy if exists "Auto finance docs insert" on storage.objects;
create policy "Auto finance docs insert"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'auto-finance-documents'
  and (storage.foldername(name))[1] =
      coalesce(public.finance_current_workspace_id(), '00000000-0000-4000-8000-000000000001'::uuid)::text
);

drop policy if exists "Auto finance docs update" on storage.objects;
create policy "Auto finance docs update"
on storage.objects for update to authenticated
using (
  bucket_id = 'auto-finance-documents'
  and (storage.foldername(name))[1] =
      coalesce(public.finance_current_workspace_id(), '00000000-0000-4000-8000-000000000001'::uuid)::text
)
with check (
  bucket_id = 'auto-finance-documents'
  and (storage.foldername(name))[1] =
      coalesce(public.finance_current_workspace_id(), '00000000-0000-4000-8000-000000000001'::uuid)::text
);

drop policy if exists "Auto finance docs delete" on storage.objects;
create policy "Auto finance docs delete"
on storage.objects for delete to authenticated
using (
  bucket_id = 'auto-finance-documents'
  and (storage.foldername(name))[1] =
      coalesce(public.finance_current_workspace_id(), '00000000-0000-4000-8000-000000000001'::uuid)::text
);

notify pgrst, 'reload schema';

commit;

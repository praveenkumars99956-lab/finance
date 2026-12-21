-- Auto Finance: Verification/KYC, commission loans, endorsement/hypothecation,
-- and asset recovery/cease tracking. Additive only (new auto_* tables/columns).

begin;

-- Extend the module-owned vehicle table only; no existing tables changed.
alter table public.auto_vehicles
  add column if not exists no_fine_no_case boolean not null default false,
  add column if not exists challan_status text not null default 'pending',
  add column if not exists challan_reference text,
  add column if not exists aadhar_number text,
  add column if not exists aadhar_verification_status text not null default 'pending',
  add column if not exists mparivahan_reference text,
  add column if not exists rc_book_verification_status text not null default 'pending',
  add column if not exists rc_finance_bank_name text,
  add column if not exists rc_customer_match boolean not null default false,
  add column if not exists rc_bank_name_match boolean not null default false,
  add column if not exists document_submission_status text not null default 'pending',
  add column if not exists endorsement_status text not null default 'Not Determined';

update public.auto_vehicles
set endorsement_status = 'Not Determined'
where endorsement_status is null or btrim(endorsement_status) = '';

alter table public.auto_vehicles drop constraint if exists auto_vehicles_challan_status_check;
alter table public.auto_vehicles add constraint auto_vehicles_challan_status_check
  check (challan_status in ('pending','verified','flagged','cleared'));
alter table public.auto_vehicles drop constraint if exists auto_vehicles_aadhar_status_check;
alter table public.auto_vehicles add constraint auto_vehicles_aadhar_status_check
  check (aadhar_verification_status in ('pending','verified','rejected'));
alter table public.auto_vehicles drop constraint if exists auto_vehicles_rc_status_check;
alter table public.auto_vehicles add constraint auto_vehicles_rc_status_check
  check (rc_book_verification_status in ('pending','verified','rejected'));
alter table public.auto_vehicles drop constraint if exists auto_vehicles_doc_submission_check;
alter table public.auto_vehicles add constraint auto_vehicles_doc_submission_check
  check (document_submission_status in ('pending','partial','submitted','verified'));
alter table public.auto_vehicles drop constraint if exists auto_vehicles_endorsement_check;
alter table public.auto_vehicles add constraint auto_vehicles_endorsement_check
  check (endorsement_status in ('Not Determined','Completed','Cleared'));

create table if not exists public.auto_verification_documents (
  id bigint generated always as identity primary key,
  workspace_id uuid not null default coalesce(public.finance_current_workspace_id(), '00000000-0000-4000-8000-000000000001'::uuid),
  vehicle_id bigint not null references public.auto_vehicles(id) on delete cascade,
  document_type text not null,
  file_name text,
  file_url text,
  storage_path text,
  verification_status text not null default 'pending',
  verified_by uuid references auth.users(id),
  verified_at timestamptz,
  notes text,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint auto_verification_doc_type_check check (
    document_type in ('aadhar','rc_book','mparivahan','challan','car_details','do_sheet','jameen_proof','other')
  ),
  constraint auto_verification_doc_status_check check (
    verification_status in ('pending','uploaded','verified','rejected')
  )
);

create unique index if not exists auto_verification_doc_vehicle_type_uidx
  on public.auto_verification_documents (vehicle_id, document_type)
  where verification_status <> 'rejected';
create index if not exists auto_verification_doc_workspace_idx on public.auto_verification_documents (workspace_id);

create table if not exists public.auto_commission_loans (
  id bigint generated always as identity primary key,
  workspace_id uuid not null default coalesce(public.finance_current_workspace_id(), '00000000-0000-4000-8000-000000000001'::uuid),
  finance_record_id bigint references public.finance_records(id) on delete set null,
  vehicle_id bigint references public.auto_vehicles(id) on delete set null,
  customer_id bigint references public.customers(id) on delete set null,
  principal_amount numeric(14,2) not null,
  commission_rate_per_lakh numeric(14,2) not null default 2000,
  commission_amount numeric(14,2) not null default 0,
  installment_count integer,
  installment_amount numeric(14,2),
  start_date date,
  is_active boolean not null default true,
  notes text,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint auto_commission_loan_amount_check check (principal_amount >= 0),
  constraint auto_commission_rate_check check (commission_rate_per_lakh >= 0)
);

create index if not exists auto_commission_loan_workspace_idx on public.auto_commission_loans (workspace_id);
create index if not exists auto_commission_loan_vehicle_idx on public.auto_commission_loans (vehicle_id);

alter table public.auto_recovery_cases
  add column if not exists cease_status text not null default 'not_ceased',
  add column if not exists ceased_on date,
  add column if not exists cease_reference text;

alter table public.auto_recovery_cases drop constraint if exists auto_recovery_cease_status_check;
alter table public.auto_recovery_cases add constraint auto_recovery_cease_status_check
  check (cease_status in ('not_ceased','notice_issued','ceased','released'));

create table if not exists public.auto_cease_penalty_links (
  id bigint generated always as identity primary key,
  workspace_id uuid not null default coalesce(public.finance_current_workspace_id(), '00000000-0000-4000-8000-000000000001'::uuid),
  recovery_case_id bigint not null references public.auto_recovery_cases(id) on delete cascade,
  penalty_ledger_id bigint not null references public.auto_penalty_ledger(id) on delete cascade,
  linked_by uuid references auth.users(id),
  linked_at timestamptz not null default now(),
  notes text,
  constraint auto_cease_penalty_link_uidx unique (recovery_case_id, penalty_ledger_id)
);

create table if not exists public.auto_endorsement_history (
  id bigint generated always as identity primary key,
  workspace_id uuid not null default coalesce(public.finance_current_workspace_id(), '00000000-0000-4000-8000-000000000001'::uuid),
  vehicle_id bigint not null references public.auto_vehicles(id) on delete cascade,
  status text not null,
  changed_by uuid references auth.users(id),
  changed_at timestamptz not null default now(),
  reference text,
  notes text,
  constraint auto_endorsement_history_status_check check (status in ('Not Determined','Completed','Cleared'))
);

create index if not exists auto_endorsement_history_vehicle_idx on public.auto_endorsement_history (vehicle_id);

-- RLS + grants for new tables (workspace boundary, same pattern as foundation v2).
do $$
declare
  t text;
  has_ws_fn boolean;
  tables text[] := array[
    'auto_verification_documents','auto_commission_loans','auto_cease_penalty_links','auto_endorsement_history'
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
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_workspace_select', t);
    execute format('drop policy if exists %I on public.%I', t || '_workspace_insert', t);
    execute format('drop policy if exists %I on public.%I', t || '_workspace_update', t);
    execute format('drop policy if exists %I on public.%I', t || '_workspace_delete', t);
    execute format('create policy %I on public.%I for select to authenticated using (%s)', t || '_workspace_select', t, ws_expr);
    execute format('create policy %I on public.%I for insert to authenticated with check (%s)', t || '_workspace_insert', t, ws_expr);
    execute format('create policy %I on public.%I for update to authenticated using (%s) with check (%s)', t || '_workspace_update', t, ws_expr, ws_expr);
    execute format('create policy %I on public.%I for delete to authenticated using (%s)', t || '_workspace_delete', t, ws_expr);
    execute format('grant select, insert, update, delete on table public.%I to authenticated', t);
  end loop;
end $$;

-- Storage bucket for document uploads (private). Uploads are exposed to the app via signed URLs.
insert into storage.buckets (id, name, public, file_size_limit)
values ('auto-finance-documents', 'auto-finance-documents', false, 10485760)
on conflict (id) do nothing;

-- Allow authenticated users to manage files under a workspace-prefixed path.
drop policy if exists "Auto finance docs read" on storage.objects;
create policy "Auto finance docs read"
on storage.objects for select to authenticated
using (bucket_id = 'auto-finance-documents');

drop policy if exists "Auto finance docs insert" on storage.objects;
create policy "Auto finance docs insert"
on storage.objects for insert to authenticated
with check (bucket_id = 'auto-finance-documents');

drop policy if exists "Auto finance docs update" on storage.objects;
create policy "Auto finance docs update"
on storage.objects for update to authenticated
using (bucket_id = 'auto-finance-documents')
with check (bucket_id = 'auto-finance-documents');

drop policy if exists "Auto finance docs delete" on storage.objects;
create policy "Auto finance docs delete"
on storage.objects for delete to authenticated
using (bucket_id = 'auto-finance-documents');

notify pgrst, 'reload schema';

commit;

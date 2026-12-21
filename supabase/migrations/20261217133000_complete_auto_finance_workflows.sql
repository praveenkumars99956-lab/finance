-- Complete the Auto Finance module workflows (module-owned objects only).
-- Adds: mParivahan verification status, endorsement status on hypothecation records,
-- and flexible repayment installments with adjustment/payment status.

begin;

-- mParivahan verification status for the registration number check.
alter table public.auto_vehicles
  add column if not exists mparivahan_verification_status text not null default 'pending';

alter table public.auto_vehicles drop constraint if exists auto_vehicles_mparivahan_status_check;
alter table public.auto_vehicles add constraint auto_vehicles_mparivahan_status_check
  check (mparivahan_verification_status in ('pending','verified','rejected'));

-- Endorsement status also lives on the hypothecation record (not only vehicle).
alter table public.auto_hypothecation_records
  add column if not exists endorsement_status text not null default 'Not Determined';

update public.auto_hypothecation_records
set endorsement_status = 'Not Determined'
where endorsement_status is null or btrim(endorsement_status) = '';

alter table public.auto_hypothecation_records drop constraint if exists auto_hypothecation_endorsement_check;
alter table public.auto_hypothecation_records add constraint auto_hypothecation_endorsement_check
  check (endorsement_status in ('Not Determined','Completed','Cleared'));

-- Flexible repayment installments (isolated from existing repayment_schedule ledger).
create table if not exists public.auto_repayment_installments (
  id bigint generated always as identity primary key,
  workspace_id uuid not null default coalesce(public.finance_current_workspace_id(), '00000000-0000-4000-8000-000000000001'::uuid),
  terms_id bigint not null references public.auto_repayment_terms(id) on delete cascade,
  vehicle_id bigint references public.auto_vehicles(id) on delete set null,
  finance_record_id bigint references public.finance_records(id) on delete set null,
  installment_number integer not null,
  due_date date not null,
  due_amount numeric(14,2) not null default 0,
  paid_amount numeric(14,2) not null default 0,
  payment_status text not null default 'pending',
  adjusted_from_id bigint references public.auto_repayment_installments(id),
  adjustment_reason text,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint auto_repayment_installment_status_check check (payment_status in ('pending','partial','paid','overdue','waived')),
  constraint auto_repayment_installment_number_check check (installment_number > 0),
  constraint auto_repayment_installment_uidx unique (terms_id, installment_number)
);

create index if not exists auto_repayment_installments_vehicle_idx on public.auto_repayment_installments (vehicle_id);
create index if not exists auto_repayment_installments_due_idx on public.auto_repayment_installments (due_date);

alter table public.auto_repayment_installments enable row level security;

do $$
declare
  t text := 'auto_repayment_installments';
  has_ws_fn boolean;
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

  execute format('drop policy if exists %I on public.%I', t || '_workspace_select', t);
  execute format('drop policy if exists %I on public.%I', t || '_workspace_insert', t);
  execute format('drop policy if exists %I on public.%I', t || '_workspace_update', t);
  execute format('drop policy if exists %I on public.%I', t || '_workspace_delete', t);
  execute format('create policy %I on public.%I for select to authenticated using (%s)', t || '_workspace_select', t, ws_expr);
  execute format('create policy %I on public.%I for insert to authenticated with check (%s)', t || '_workspace_insert', t, ws_expr);
  execute format('create policy %I on public.%I for update to authenticated using (%s) with check (%s)', t || '_workspace_update', t, ws_expr, ws_expr);
  execute format('create policy %I on public.%I for delete to authenticated using (%s)', t || '_workspace_delete', t, ws_expr);
  execute format('grant select, insert, update, delete on table public.%I to authenticated', t);
end $$;

notify pgrst, 'reload schema';

commit;

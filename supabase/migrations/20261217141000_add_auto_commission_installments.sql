-- Monthly commission loan installment ledger (module-owned objects only).

begin;

create table if not exists public.auto_commission_installments (
  id bigint generated always as identity primary key,
  workspace_id uuid not null default coalesce(public.finance_current_workspace_id(), '00000000-0000-4000-8000-000000000001'::uuid),
  commission_loan_id bigint not null references public.auto_commission_loans(id) on delete cascade,
  vehicle_id bigint references public.auto_vehicles(id) on delete set null,
  installment_number integer not null,
  due_date date not null,
  due_amount numeric(14,2) not null default 0,
  paid_amount numeric(14,2) not null default 0,
  payment_status text not null default 'pending',
  adjusted_from_id bigint references public.auto_commission_installments(id),
  adjustment_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint auto_commission_installment_status_check check (payment_status in ('pending','partial','paid','overdue','waived')),
  constraint auto_commission_installment_number_check check (installment_number > 0),
  constraint auto_commission_installment_uidx unique (commission_loan_id, installment_number)
);

create index if not exists auto_commission_installments_vehicle_idx
  on public.auto_commission_installments (vehicle_id);
create index if not exists auto_commission_installments_workspace_idx
  on public.auto_commission_installments (workspace_id);

alter table public.auto_commission_installments enable row level security;

do $$
declare
  t text := 'auto_commission_installments';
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

  if pg_get_serial_sequence('public.' || t, 'id') is not null then
    execute format('grant usage, select on sequence %s to authenticated', pg_get_serial_sequence('public.' || t, 'id')::regclass);
  end if;
end $$;

notify pgrst, 'reload schema';

commit;

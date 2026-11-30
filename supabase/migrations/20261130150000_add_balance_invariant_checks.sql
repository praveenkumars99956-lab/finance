-- Database-boundary balance invariants. The triggers stop malformed writes at
-- the table edge; the checker function lets us audit existing data after the
-- migrations are applied.

create or replace function public.finance_payment_balance_invariant_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $body$
begin
  -- Legacy rows used 0/0 as an unknown-value sentinel. Do not reject them;
  -- only enforce the invariant when the RPC supplied real transition values.
  if new.balance_before is null or new.balance_after is null then
    return new;
  end if;

  if new.balance_before = 0 and new.balance_after = 0 then
    return new;
  end if;

  if new.payment_amount is null or new.payment_amount <= 0 then
    raise exception 'Payment amount must be greater than zero';
  end if;

  if new.payment_amount > new.balance_before + 0.01 then
    raise exception 'Payment cannot exceed the recorded balance before payment';
  end if;

  if abs((new.balance_before - new.payment_amount) - new.balance_after) > 0.01 then
    raise exception 'Payment balance_before/balance_after transition is inconsistent';
  end if;

  return new;
end;
$body$;

drop trigger if exists finance_payments_balance_invariant_guard on public.finance_payments;
create trigger finance_payments_balance_invariant_guard
  before insert or update on public.finance_payments
  for each row execute function public.finance_payment_balance_invariant_guard();

create or replace function public.finance_schedule_paid_amount_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $body$
begin
  if new.paid_amount is null then
    return new;
  end if;

  if new.paid_amount < 0 then
    raise exception 'Schedule paid amount cannot be negative';
  end if;

  if new.due_amount is not null and new.paid_amount > new.due_amount + 0.01 then
    raise exception 'Schedule paid amount cannot exceed the instalment due amount';
  end if;

  return new;
end;
$body$;

drop trigger if exists repayment_schedule_paid_amount_guard on public.repayment_schedule;
create trigger repayment_schedule_paid_amount_guard
  before insert or update on public.repayment_schedule
  for each row execute function public.finance_schedule_paid_amount_guard();

create or replace function public.finance_check_balance_invariants()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $body$
declare
  v_default_workspace uuid := '00000000-0000-4000-8000-000000000001'::uuid;
  v_workspace uuid := coalesce(public.finance_current_workspace_id(), v_default_workspace);
  v_payment_caps bigint := 0;
  v_balance_transitions bigint := 0;
  v_schedule_allocation bigint := 0;
  v_schedule_overpayment bigint := 0;
  v_closed_loans bigint := 0;
  v_interest_replay bigint := 0;
  v_settlement_variance bigint := 0;
begin
  if auth.uid() is null then
    raise exception 'Login session not found';
  end if;

  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Only an administrator can run balance invariant checks';
  end if;

  -- 1. A posted payment cannot be larger than the balance it started from.
  select count(*)
  into v_payment_caps
  from public.finance_payments p
  join public.finance_records f on f.id = p.finance_record_id
  where coalesce(f.workspace_id, v_default_workspace) = v_workspace
    and coalesce(p.balance_before, 0) > 0
    and coalesce(p.payment_amount, 0) > p.balance_before + 0.01;

  -- 2. Ledger transitions must satisfy before - payment = after.
  select count(*)
  into v_balance_transitions
  from public.finance_payments p
  join public.finance_records f on f.id = p.finance_record_id
  where coalesce(f.workspace_id, v_default_workspace) = v_workspace
    and p.balance_before is not null
    and p.balance_after is not null
    and not (p.balance_before = 0 and p.balance_after = 0)
    and abs(
      (p.balance_before - coalesce(p.payment_amount, 0)) - p.balance_after
    ) > 0.01;

  -- 3. Fresh schedules must allocate exactly the stored pending balance.
  select count(*)
  into v_schedule_allocation
  from public.finance_records f
  where coalesce(f.workspace_id, v_default_workspace) = v_workspace
    and public.finance_normalize_type(f.finance_type) in ('daily', 'weekly', 'monthly')
    and not exists (
      select 1 from public.finance_payments p
      where p.finance_record_id = f.id
    )
    and exists (
      select 1 from public.repayment_schedule s
      where s.finance_record_id = f.id
    )
    and abs(
      coalesce((
        select sum(s.due_amount - coalesce(s.paid_amount, 0))
        from public.repayment_schedule s
        where s.finance_record_id = f.id
      ), 0) - greatest(coalesce(f.pending, 0), 0)
    ) > 0.01;

  -- 4. No instalment can be overpaid.
  select count(*)
  into v_schedule_overpayment
  from public.repayment_schedule s
  join public.finance_records f on f.id = s.finance_record_id
  where coalesce(f.workspace_id, v_default_workspace) = v_workspace
    and coalesce(s.paid_amount, 0) > coalesce(s.due_amount, 0) + 0.01;

  -- 5. Closed loans cannot carry an outstanding balance.
  select count(*)
  into v_closed_loans
  from public.finance_records f
  where coalesce(f.workspace_id, v_default_workspace) = v_workspace
    and lower(trim(coalesce(f.loan_status, ''))) = 'closed'
    and coalesce(f.pending, 0) > 0.01;

  -- 6. Interest-only pending must equal the final replayed ledger balance.
  select count(*)
  into v_interest_replay
  from public.finance_records f
  where coalesce(f.workspace_id, v_default_workspace) = v_workspace
    and public.finance_normalize_type(f.finance_type) = 'interest_only'
    and exists (
      select 1 from public.finance_payments p
      where p.finance_record_id = f.id
    )
    and abs(
      coalesce(f.pending, 0) - coalesce((
        select p.balance_after
        from public.finance_payments p
        where p.finance_record_id = f.id
        order by p.payment_date desc, p.created_at desc, p.id desc
        limit 1
      ), 0)
    ) > 0.01;

  -- 7. A settlement's covered amount must equal its components. `variance` is
  --    the uncollected balance remaining after this settlement
  --    (available_at_settlement - covered), not a difference between the
  --    components, which is zero by construction. A fully settled row has no
  --    remaining variance; partial rows may still carry some.
  select count(*)
  into v_settlement_variance
  from public.agent_settlements s
  where coalesce(s.workspace_id, v_default_workspace) = v_workspace
    and (
      coalesce(s.remitted_amount, 0) < 0
      or coalesce(s.returned_amount, 0) < 0
      or coalesce(s.total_collected, 0) < 0
      or coalesce(s.variance, 0) < -0.01
      or abs(
        (coalesce(s.remitted_amount, 0) + coalesce(s.returned_amount, 0))
        - coalesce(s.total_collected, 0)
      ) > 0.01
      or (
        lower(trim(coalesce(s.status, ''))) = 'settled'
        and abs(coalesce(s.variance, 0)) > 0.01
      )
      or lower(trim(coalesce(s.status, ''))) not in ('settled', 'partial', 'pending')
    );

  return jsonb_build_object(
    'workspace_id', v_workspace,
    'passed', (
      v_payment_caps = 0
      and v_balance_transitions = 0
      and v_schedule_allocation = 0
      and v_schedule_overpayment = 0
      and v_closed_loans = 0
      and v_interest_replay = 0
      and v_settlement_variance = 0
    ),
    'payment_cap_violations', v_payment_caps,
    'balance_transition_violations', v_balance_transitions,
    'schedule_allocation_violations', v_schedule_allocation,
    'schedule_overpayment_violations', v_schedule_overpayment,
    'closed_loan_violations', v_closed_loans,
    'interest_only_replay_violations', v_interest_replay,
    'settlement_variance_violations', v_settlement_variance
  );
end;
$body$;

revoke all on function public.finance_check_balance_invariants() from public, anon;
grant execute on function public.finance_check_balance_invariants() to authenticated, service_role;

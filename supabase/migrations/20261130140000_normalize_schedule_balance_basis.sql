-- One balance basis for every generated schedule: `finance_records.pending`.
-- "Already Paid" is informational on the create form; the payable amount left
-- to schedule is the stored pending balance. Generators distribute that value
-- in integer cents so the schedule total is exact.

create or replace function public.finance_schedule_payable_cents(p_finance_record_id bigint)
returns bigint
language sql
stable
security definer
set search_path = public
as $$
  select round(greatest(coalesce(pending, 0), 0) * 100)::bigint
  from public.finance_records
  where id = p_finance_record_id;
$$;

revoke all on function public.finance_schedule_payable_cents(bigint)
  from public, anon, authenticated;
grant execute on function public.finance_schedule_payable_cents(bigint) to service_role;

-- Drop legacy void-returning stubs before recreating with a jsonb result.
drop function if exists public.generate_daily_schedule(bigint);
create or replace function public.generate_daily_schedule(p_finance_record_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = public
as $body$
declare
  finance_row public.finance_records%rowtype;
  installment_count integer;
  payable_cents bigint;
  base_cents bigint;
  remainder_cents bigint;
  i integer;
begin
  if auth.uid() is null then
    raise exception 'Login session not found';
  end if;
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Only an administrator can generate this schedule';
  end if;
  perform public.finance_assert_record_workspace(p_finance_record_id);

  select * into finance_row from public.finance_records
  where id = p_finance_record_id for update;
  if not found then
    raise exception 'Finance record not found';
  end if;

  if exists (select 1 from public.repayment_schedule where finance_record_id = p_finance_record_id) then
    return jsonb_build_object('finance_record_id', p_finance_record_id, 'installments', 0, 'already_generated', true);
  end if;

  installment_count := coalesce(nullif(split_part(coalesce(finance_row.period, ''), ' ', 1), '')::integer, 0);
  if installment_count <= 0 and finance_row.entry_date is not null and finance_row.ending_date is not null then
    installment_count := greatest((finance_row.ending_date - finance_row.entry_date)::integer, 1);
  end if;
  if installment_count <= 0 then
    raise exception 'Cannot determine the number of daily installments';
  end if;

  payable_cents := public.finance_schedule_payable_cents(p_finance_record_id);
  base_cents := payable_cents / installment_count;
  remainder_cents := payable_cents % installment_count;

  for i in 1..installment_count loop
    insert into public.repayment_schedule (
      finance_record_id, installment_number, due_date, due_amount, paid_amount
    ) values (
      p_finance_record_id,
      i,
      finance_row.entry_date + (i - 1),
      case when i <= remainder_cents
        then (base_cents + 1)::numeric / 100
        else base_cents::numeric / 100
      end,
      0
    );
  end loop;

  return jsonb_build_object('finance_record_id', p_finance_record_id, 'installments', installment_count, 'already_generated', false);
end;
$body$;

drop function if exists public.generate_weekly_schedule(bigint);
create or replace function public.generate_weekly_schedule(p_finance_record_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = public
as $body$
declare
  finance_row public.finance_records%rowtype;
  installment_count integer;
  payable_cents bigint;
  base_cents bigint;
  remainder_cents bigint;
  i integer;
begin
  if auth.uid() is null then
    raise exception 'Login session not found';
  end if;
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Only an administrator can generate this schedule';
  end if;
  perform public.finance_assert_record_workspace(p_finance_record_id);

  select * into finance_row from public.finance_records
  where id = p_finance_record_id for update;
  if not found then
    raise exception 'Finance record not found';
  end if;
  if public.finance_normalize_type(finance_row.finance_type) <> 'weekly' then
    raise exception 'Finance record is not a weekly loan';
  end if;

  if exists (select 1 from public.repayment_schedule where finance_record_id = p_finance_record_id) then
    return jsonb_build_object('finance_record_id', p_finance_record_id, 'installments', 0, 'already_generated', true);
  end if;

  installment_count := coalesce(nullif(split_part(coalesce(finance_row.period, ''), ' ', 1), '')::integer, 0);
  if installment_count <= 0 and finance_row.entry_date is not null and finance_row.ending_date is not null then
    installment_count := greatest(
      ceil((finance_row.ending_date - finance_row.entry_date)::numeric / 7)::integer,
      1
    );
  end if;
  if installment_count <= 0 then
    raise exception 'Cannot determine the number of weekly installments';
  end if;

  payable_cents := public.finance_schedule_payable_cents(p_finance_record_id);
  base_cents := payable_cents / installment_count;
  remainder_cents := payable_cents % installment_count;

  for i in 1..installment_count loop
    insert into public.repayment_schedule (
      finance_record_id, installment_number, due_date, due_amount, paid_amount
    ) values (
      p_finance_record_id,
      i,
      finance_row.entry_date + ((i - 1) * 7),
      case when i <= remainder_cents
        then (base_cents + 1)::numeric / 100
        else base_cents::numeric / 100
      end,
      0
    );
  end loop;

  return jsonb_build_object('finance_record_id', p_finance_record_id, 'installments', installment_count, 'already_generated', false);
end;
$body$;

drop function if exists public.generate_monthly_schedule(bigint);
create or replace function public.generate_monthly_schedule(p_finance_record_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = public
as $body$
declare
  finance_row public.finance_records%rowtype;
  installment_count integer;
  payable_cents bigint;
  base_cents bigint;
  remainder_cents bigint;
  i integer;
begin
  if auth.uid() is null then
    raise exception 'Login session not found';
  end if;
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Only an administrator can generate this schedule';
  end if;
  perform public.finance_assert_record_workspace(p_finance_record_id);

  select * into finance_row from public.finance_records
  where id = p_finance_record_id for update;
  if not found then
    raise exception 'Finance record not found';
  end if;
  if public.finance_normalize_type(finance_row.finance_type) <> 'monthly' then
    raise exception 'Finance record is not a monthly loan';
  end if;

  if exists (select 1 from public.repayment_schedule where finance_record_id = p_finance_record_id) then
    return jsonb_build_object('finance_record_id', p_finance_record_id, 'installments', 0, 'already_generated', true);
  end if;

  installment_count := coalesce(nullif(split_part(coalesce(finance_row.period, ''), ' ', 1), '')::integer, 0);
  if installment_count <= 0 then
    raise exception 'Cannot determine the number of monthly installments';
  end if;

  payable_cents := public.finance_schedule_payable_cents(p_finance_record_id);
  base_cents := payable_cents / installment_count;
  remainder_cents := payable_cents % installment_count;

  for i in 1..installment_count loop
    insert into public.repayment_schedule (
      finance_record_id, installment_number, due_date, due_amount, paid_amount
    ) values (
      p_finance_record_id,
      i,
      (finance_row.entry_date + make_interval(months => i - 1))::date,
      case when i <= remainder_cents
        then (base_cents + 1)::numeric / 100
        else base_cents::numeric / 100
      end,
      0
    );
  end loop;

  return jsonb_build_object('finance_record_id', p_finance_record_id, 'installments', installment_count, 'already_generated', false);
end;
$body$;

create or replace function public.reset_weekly_schedule(p_finance_record_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = public
as $body$
declare
  finance_row public.finance_records%rowtype;
  v_role text := public.current_user_role();
  installment_count integer;
  payable_cents bigint;
  base_cents bigint;
  remainder_cents bigint;
  i integer;
begin
  if auth.uid() is null then
    raise exception 'Login session not found';
  end if;
  if v_role is null or v_role not in ('admin', 'client') then
    raise exception 'Not allowed to reset this schedule';
  end if;
  perform public.finance_assert_record_workspace(p_finance_record_id);

  select * into finance_row from public.finance_records
  where id = p_finance_record_id for update;
  if not found then
    raise exception 'Finance record not found';
  end if;
  if public.finance_normalize_type(finance_row.finance_type) <> 'weekly' then
    raise exception 'Finance record is not a weekly loan';
  end if;
  if exists (
    select 1 from public.finance_payments
    where finance_record_id = p_finance_record_id
  ) then
    raise exception 'Schedule cannot be reset after payments have been recorded';
  end if;

  installment_count := coalesce(nullif(split_part(coalesce(finance_row.period, ''), ' ', 1), '')::integer, 0);
  if installment_count <= 0 and finance_row.entry_date is not null and finance_row.ending_date is not null then
    installment_count := greatest(
      ceil((finance_row.ending_date - finance_row.entry_date)::numeric / 7)::integer,
      1
    );
  end if;
  if installment_count <= 0 then
    raise exception 'Cannot determine the number of weekly installments';
  end if;

  payable_cents := public.finance_schedule_payable_cents(p_finance_record_id);
  base_cents := payable_cents / installment_count;
  remainder_cents := payable_cents % installment_count;

  delete from public.repayment_schedule
  where finance_record_id = p_finance_record_id;

  for i in 1..installment_count loop
    insert into public.repayment_schedule (
      finance_record_id, installment_number, due_date, due_amount, paid_amount
    ) values (
      p_finance_record_id,
      i,
      finance_row.entry_date + ((i - 1) * 7),
      case when i <= remainder_cents
        then (base_cents + 1)::numeric / 100
        else base_cents::numeric / 100
      end,
      0
    );
  end loop;

  return jsonb_build_object('finance_record_id', p_finance_record_id, 'installments', installment_count, 'already_generated', false);
end;
$body$;

create or replace function public.reset_monthly_schedule(p_finance_record_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = public
as $body$
declare
  finance_row public.finance_records%rowtype;
  v_role text := public.current_user_role();
  installment_count integer;
  payable_cents bigint;
  base_cents bigint;
  remainder_cents bigint;
  i integer;
begin
  if auth.uid() is null then
    raise exception 'Login session not found';
  end if;
  if v_role is null or v_role not in ('admin', 'client') then
    raise exception 'Not allowed to reset this schedule';
  end if;
  perform public.finance_assert_record_workspace(p_finance_record_id);

  select * into finance_row from public.finance_records
  where id = p_finance_record_id for update;
  if not found then
    raise exception 'Finance record not found';
  end if;
  if public.finance_normalize_type(finance_row.finance_type) <> 'monthly' then
    raise exception 'Finance record is not a monthly loan';
  end if;
  if exists (
    select 1 from public.finance_payments
    where finance_record_id = p_finance_record_id
  ) then
    raise exception 'Schedule cannot be reset after payments have been recorded';
  end if;

  installment_count := coalesce(nullif(split_part(coalesce(finance_row.period, ''), ' ', 1), '')::integer, 0);
  if installment_count <= 0 then
    raise exception 'Cannot determine the number of monthly installments';
  end if;

  payable_cents := public.finance_schedule_payable_cents(p_finance_record_id);
  base_cents := payable_cents / installment_count;
  remainder_cents := payable_cents % installment_count;

  delete from public.repayment_schedule
  where finance_record_id = p_finance_record_id;

  for i in 1..installment_count loop
    insert into public.repayment_schedule (
      finance_record_id, installment_number, due_date, due_amount, paid_amount
    ) values (
      p_finance_record_id,
      i,
      (finance_row.entry_date + make_interval(months => i - 1))::date,
      case when i <= remainder_cents
        then (base_cents + 1)::numeric / 100
        else base_cents::numeric / 100
      end,
      0
    );
  end loop;

  return jsonb_build_object('finance_record_id', p_finance_record_id, 'installments', installment_count, 'already_generated', false);
end;
$body$;

revoke all on function public.generate_daily_schedule(bigint) from public, anon;
revoke all on function public.generate_weekly_schedule(bigint) from public, anon;
revoke all on function public.generate_monthly_schedule(bigint) from public, anon;
revoke all on function public.reset_weekly_schedule(bigint) from public, anon;
revoke all on function public.reset_monthly_schedule(bigint) from public, anon;

grant execute on function public.generate_daily_schedule(bigint) to authenticated, service_role;
grant execute on function public.generate_weekly_schedule(bigint) to authenticated, service_role;
grant execute on function public.generate_monthly_schedule(bigint) to authenticated, service_role;
grant execute on function public.reset_weekly_schedule(bigint) to authenticated, service_role;
grant execute on function public.reset_monthly_schedule(bigint) to authenticated, service_role;

-- Idempotent reconciliation for existing loans with no posted collections.
-- Schedules that already match pending are left alone; paid schedules are not
-- rewritten because their instalment history is authoritative.
do $body$
declare
  record_row record;
  current_unpaid numeric;
  schedule_count integer;
  target_balance numeric;
  target_cents bigint;
  base_cents bigint;
  remainder_cents bigint;
  installment_count integer;
  i integer;
begin
  for record_row in
    select
      f.id,
      public.finance_normalize_type(f.finance_type) as normalized_type,
      f.pending,
      f.entry_date,
      f.ending_date,
      f.period
    from public.finance_records f
    where public.finance_normalize_type(f.finance_type) in ('daily', 'weekly', 'monthly')
      and not exists (
        select 1 from public.finance_payments p
        where p.finance_record_id = f.id
      )
  loop
    select
      coalesce(sum(due_amount - coalesce(paid_amount, 0)), 0),
      count(*)
    into current_unpaid, schedule_count
    from public.repayment_schedule
    where finance_record_id = record_row.id;

    if schedule_count = 0 then
      continue;
    end if;

    target_balance := greatest(coalesce(record_row.pending, 0), 0);
    if abs(current_unpaid - target_balance) < 0.01 then
      continue;
    end if;

    installment_count := coalesce(nullif(split_part(coalesce(record_row.period, ''), ' ', 1), '')::integer, 0);
    if installment_count <= 0 and record_row.entry_date is not null and record_row.ending_date is not null then
      installment_count := case record_row.normalized_type
        when 'daily' then greatest((record_row.ending_date - record_row.entry_date)::integer, 1)
        when 'weekly' then greatest(ceil((record_row.ending_date - record_row.entry_date)::numeric / 7)::integer, 1)
        else 0
      end;
    end if;
    if installment_count <= 0 then
      installment_count := schedule_count;
    end if;

    delete from public.repayment_schedule
    where finance_record_id = record_row.id;

    target_cents := round(target_balance * 100)::bigint;
    if target_cents <= 0 then
      continue;
    end if;

    base_cents := target_cents / installment_count;
    remainder_cents := target_cents % installment_count;

    for i in 1..installment_count loop
      insert into public.repayment_schedule (
        finance_record_id, installment_number, due_date, due_amount, paid_amount
      ) values (
        record_row.id,
        i,
        case record_row.normalized_type
          when 'weekly' then coalesce(record_row.entry_date, current_date) + ((i - 1) * 7)
          when 'monthly' then (coalesce(record_row.entry_date, current_date) + make_interval(months => i - 1))::date
          else coalesce(record_row.entry_date, current_date) + (i - 1)
        end,
        case when i <= remainder_cents
          then (base_cents + 1)::numeric / 100
          else base_cents::numeric / 100
        end,
        0
      );
    end loop;
  end loop;
end;
$body$;

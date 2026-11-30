-- Move agent settlement arithmetic to the database. The browser can still
-- display totals, but the authoritative values used to write a settlement are
-- calculated in one transaction so two admins cannot settle the same collections.

create or replace function public.finance_agent_settlement_totals(p_agent_id bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $body$
declare
  v_default_workspace uuid := '00000000-0000-4000-8000-000000000001'::uuid;
  v_workspace uuid := coalesce(public.finance_current_workspace_id(), v_default_workspace);
  v_assigned numeric := 0;
  v_collected numeric := 0;
  v_previously_settled numeric := 0;
begin
  if auth.uid() is null then
    raise exception 'Login session not found';
  end if;

  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Only an administrator can calculate settlements';
  end if;

  if not exists (
    select 1
    from public.agents a
    where a.id = p_agent_id
      and coalesce(a.workspace_id, v_default_workspace) = v_workspace
  ) then
    raise exception 'Agent not found in this workspace';
  end if;

  -- Mirror filterAssignedFinance(): a category assignment covers the exact
  -- product type, an "all" type, or an empty legacy type. EXISTS avoids
  -- double-counting when an agent has both a specific and an all assignment.
  select coalesce(sum(coalesce(f.amount, 0)), 0)
  into v_assigned
  from public.finance_records f
  where coalesce(f.workspace_id, v_default_workspace) = v_workspace
    and exists (
      select 1
      from public.category_agent_assignments a
      where a.agent_id = p_agent_id
        and a.status = 'active'
        and a.category_id = f.collection_category_id
        and coalesce(a.workspace_id, v_default_workspace) = v_workspace
        and (
          public.finance_normalize_type(a.collection_type) =
            public.finance_normalize_type(f.finance_type)
          or public.finance_normalize_type(a.collection_type) = 'all'
          or coalesce(public.finance_normalize_type(a.collection_type), '') = ''
        )
    );

  select coalesce(sum(coalesce(p.payment_amount, 0)), 0)
  into v_collected
  from public.finance_payments p
  where coalesce(p.workspace_id, v_default_workspace) = v_workspace
    and exists (
      select 1
      from public.finance_records f
      where f.id = p.finance_record_id
        and coalesce(f.workspace_id, v_default_workspace) = v_workspace
        and exists (
          select 1
          from public.category_agent_assignments a
          where a.agent_id = p_agent_id
            and a.status = 'active'
            and a.category_id = f.collection_category_id
            and coalesce(a.workspace_id, v_default_workspace) = v_workspace
            and (
              public.finance_normalize_type(a.collection_type) =
                public.finance_normalize_type(f.finance_type)
              or public.finance_normalize_type(a.collection_type) = 'all'
              or coalesce(public.finance_normalize_type(a.collection_type), '') = ''
            )
        )
    );

  -- total_collected on a settlement row is the amount that settlement covered,
  -- so only settled/partial rows reduce the currently available collections.
  select coalesce(sum(coalesce(s.total_collected, 0)), 0)
  into v_previously_settled
  from public.agent_settlements s
  where s.agent_id = p_agent_id
    and coalesce(s.workspace_id, v_default_workspace) = v_workspace
    and s.status in ('settled', 'partial');

  return jsonb_build_object(
    'agent_id', p_agent_id,
    'assigned_amount', round(v_assigned, 2),
    'total_collected', round(v_collected, 2),
    'previously_settled', round(v_previously_settled, 2),
    'available_for_settlement',
      greatest(round(v_collected - v_previously_settled, 2), 0)
  );
end;
$body$;

revoke all on function public.finance_agent_settlement_totals(bigint) from public, anon;
grant execute on function public.finance_agent_settlement_totals(bigint) to authenticated, service_role;

create or replace function public.finance_create_agent_settlement(
  p_agent_id bigint,
  p_settlement_date date,
  p_remitted_amount numeric,
  p_returned_amount numeric default 0,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $body$
declare
  v_default_workspace uuid := '00000000-0000-4000-8000-000000000001'::uuid;
  v_workspace uuid := coalesce(public.finance_current_workspace_id(), v_default_workspace);
  v_totals jsonb;
  v_assigned numeric;
  v_available numeric;
  v_remitted numeric := round(coalesce(p_remitted_amount, 0), 2);
  v_returned numeric := round(coalesce(p_returned_amount, 0), 2);
  v_covered numeric;
  v_variance numeric;
  v_status text;
  v_settlement_id bigint;
begin
  if auth.uid() is null then
    raise exception 'Login session not found';
  end if;

  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Only an administrator can save settlements';
  end if;

  if p_settlement_date is null then
    raise exception 'Settlement date is required';
  end if;

  if v_remitted < 0 or v_returned < 0 then
    raise exception 'Settlement amounts cannot be negative';
  end if;

  if v_remitted = 0 and v_returned = 0 then
    raise exception 'Enter a remitted or returned amount';
  end if;

  -- Transaction-scoped workspace lock serialises concurrent settlement writes.
  perform public.finance_lock_workspace(v_workspace);

  v_totals := public.finance_agent_settlement_totals(p_agent_id);
  v_assigned := (v_totals ->> 'assigned_amount')::numeric;
  v_available := (v_totals ->> 'available_for_settlement')::numeric;
  v_covered := round(v_remitted + v_returned, 2);

  if v_covered > v_available + 0.01 then
    raise exception 'Settlement exceeds available collection: %', v_available;
  end if;

  v_variance := round(v_available - v_covered, 2);
  v_status := case
    when v_available > 0 and abs(v_variance) < 0.01 then 'settled'
    when v_covered > 0 then 'partial'
    else 'pending'
  end;

  insert into public.agent_settlements (
    agent_id,
    settlement_date,
    assigned_amount,
    total_collected,
    remitted_amount,
    returned_amount,
    variance,
    status,
    notes,
    created_by,
    workspace_id
  ) values (
    p_agent_id,
    p_settlement_date,
    v_assigned,
    v_covered,
    v_remitted,
    v_returned,
    v_variance,
    v_status,
    nullif(btrim(coalesce(p_notes, '')), ''),
    auth.uid(),
    v_workspace
  )
  returning id into v_settlement_id;

  return jsonb_build_object(
    'id', v_settlement_id,
    'agent_id', p_agent_id,
    'assigned_amount', v_assigned,
    'total_collected', v_covered,
    'remitted_amount', v_remitted,
    'returned_amount', v_returned,
    'variance', v_variance,
    'status', v_status,
    'available_for_settlement', v_available,
    'workspace_id', v_workspace
  );
end;
$body$;

revoke all on function public.finance_create_agent_settlement(bigint, date, numeric, numeric, text)
  from public, anon;
grant execute on function public.finance_create_agent_settlement(bigint, date, numeric, numeric, text)
  to authenticated, service_role;

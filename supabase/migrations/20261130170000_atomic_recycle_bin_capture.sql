-- ============================================================================
-- Atomic recycle-bin capture
-- ----------------------------------------------------------------------------
-- Capture the authoritative row inside the same transaction as the destructive
-- action. A failed snapshot aborts the delete, and a delete that fails leaves
-- no snapshot behind. Offline deletes replay through these triggers too, so a
-- separate queued snapshot is not required.
-- ============================================================================

alter table public.recycle_bin enable row level security;

create or replace function public.finance_recycle_bin_capture()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  entity_type text;
  entity_label text;
  snapshot jsonb;
  snapshot_row jsonb;
begin
  if tg_op = 'UPDATE' then
    -- Only capture an explicit active -> inactive transition on an agent.
    if tg_table_name <> 'agents'
       or old.status is not distinct from new.status
       or new.status <> 'inactive' then
      return null;
    end if;
    entity_type := 'agent_deactivation';
  else
    entity_type := case tg_table_name
      when 'finance_records' then 'finance_record'
      when 'customers' then 'customer'
      when 'agents' then 'agent'
      when 'collection_categories' then 'category'
      when 'category_agent_assignments' then 'assignment'
      when 'agent_settlements' then 'settlement'
      else null
    end;

    if entity_type is null then
      return old;
    end if;
  end if;

  snapshot_row := to_jsonb(old);
  snapshot := jsonb_build_object('row', snapshot_row);

  -- Use JSONB lookups so the shared trigger can read optional label columns
  -- without referencing fields that only exist on some of the tables.
  entity_label := case entity_type
    when 'finance_record' then coalesce(snapshot_row->>'name', old.id::text)
    when 'customer' then coalesce(snapshot_row->>'full_name', snapshot_row->>'customer_id', old.id::text)
    when 'agent' then coalesce(snapshot_row->>'full_name', snapshot_row->>'agent_id', old.id::text)
    when 'agent_deactivation' then coalesce(snapshot_row->>'full_name', snapshot_row->>'agent_id', old.id::text)
    when 'category' then coalesce(snapshot_row->>'category_name', old.id::text)
    when 'assignment' then old.id::text
    when 'settlement' then coalesce(snapshot_row->>'settlement_date', old.id::text)
    else old.id::text
  end;

  -- Loan deletes remove payment history and schedules with the parent, so save
  -- those rows while they are still visible in this BEFORE DELETE trigger.
  if tg_table_name = 'finance_records' then
    -- jsonb_set does not create missing intermediate objects, so seed children.
    snapshot := jsonb_set(snapshot, '{children}', '{}'::jsonb);

    snapshot := jsonb_set(
      snapshot,
      '{children,repayment_schedule}',
      coalesce(
        (
          select jsonb_agg(to_jsonb(schedule) order by schedule.id)
          from public.repayment_schedule schedule
          where schedule.finance_record_id = old.id
        ),
        '[]'::jsonb
      )
    );

    snapshot := jsonb_set(
      snapshot,
      '{children,finance_payments}',
      coalesce(
        (
          select jsonb_agg(to_jsonb(payment) order by payment.id)
          from public.finance_payments payment
          where payment.finance_record_id = old.id
        ),
        '[]'::jsonb
      )
    );

    snapshot := jsonb_set(
      snapshot,
      '{children,finance_principal_adjustments}',
      coalesce(
        (
          select jsonb_agg(to_jsonb(adjustment) order by adjustment.id)
          from public.finance_principal_adjustments adjustment
          where adjustment.finance_record_id = old.id
        ),
        '[]'::jsonb
      )
    );
  end if;

  insert into public.recycle_bin (
    entity_type,
    entity_id,
    entity_label,
    payload,
    deleted_by,
    workspace_id
  )
  values (
    entity_type,
    old.id::text,
    entity_label,
    snapshot,
    auth.uid(),
    old.workspace_id
  );

  if tg_op = 'UPDATE' then
    return null;
  end if;

  return old;
end;
$$;

-- DELETE captures use BEFORE so a snapshot failure rolls back the delete.
drop trigger if exists recycle_bin_capture on public.finance_records;
create trigger recycle_bin_capture
  before delete on public.finance_records
  for each row execute function public.finance_recycle_bin_capture();

drop trigger if exists recycle_bin_capture on public.customers;
create trigger recycle_bin_capture
  before delete on public.customers
  for each row execute function public.finance_recycle_bin_capture();

drop trigger if exists recycle_bin_capture on public.agents;
create trigger recycle_bin_capture
  before delete on public.agents
  for each row execute function public.finance_recycle_bin_capture();

drop trigger if exists recycle_bin_deactivation_capture on public.agents;
create trigger recycle_bin_deactivation_capture
  after update of status on public.agents
  for each row execute function public.finance_recycle_bin_capture();

drop trigger if exists recycle_bin_capture on public.collection_categories;
create trigger recycle_bin_capture
  before delete on public.collection_categories
  for each row execute function public.finance_recycle_bin_capture();

drop trigger if exists recycle_bin_capture on public.category_agent_assignments;
create trigger recycle_bin_capture
  before delete on public.category_agent_assignments
  for each row execute function public.finance_recycle_bin_capture();

drop trigger if exists recycle_bin_capture on public.agent_settlements;
create trigger recycle_bin_capture
  before delete on public.agent_settlements
  for each row execute function public.finance_recycle_bin_capture();

notify pgrst, 'reload schema';

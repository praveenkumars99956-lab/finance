-- ============================================================================
-- Atomic recycle-bin restore
-- ----------------------------------------------------------------------------
-- Restore a snapshot in one transaction: lock the bin row first, restore the
-- business row (and any cascaded loan history), then remove the snapshot. A
-- second admin restoring or purging the same item cannot leave a committed
-- business change behind, because the losing caller sees no locked snapshot
-- and makes no writes.
--
-- Every insert uses ON CONFLICT DO NOTHING, so a retry can fill in rows that
-- are still missing without overwriting newer balances or history.
-- ============================================================================

create or replace function public.finance_recycle_bin_restore(p_item_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item public.recycle_bin%rowtype;
  v_row jsonb;
  v_entity_id bigint;
  v_children jsonb;
  v_child jsonb;
  v_default_workspace text := '00000000-0000-4000-8000-000000000001';
begin
  -- IS DISTINCT FROM also rejects a NULL role instead of falling through.
  if public.current_user_role() is distinct from 'admin' then
    return jsonb_build_object('ok', false, 'reason', 'not_authorized');
  end if;

  -- Lock the snapshot before any business write. A concurrent restore or purge
  -- either waits for this transaction or finds no row after it commits.
  select *
    into v_item
    from public.recycle_bin
   where id = p_item_id
     and (
       workspace_id = public.finance_current_workspace_id()
       or (
         workspace_id is null
         and public.finance_current_workspace_id() =
             '00000000-0000-4000-8000-000000000001'::uuid
       )
     )
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'snapshot_not_found');
  end if;

  v_row := v_item.payload -> 'row';
  v_entity_id := v_item.entity_id::bigint;
  v_children := coalesce(v_item.payload -> 'children', '{}'::jsonb);

  -- The bin row is workspace-checked above. Also validate the saved business
  -- row so a crafted snapshot cannot carry data from another workspace into
  -- this one. Genuine trigger snapshots always carry the source workspace.
  if v_row is null then
    return jsonb_build_object('ok', false, 'reason', 'invalid_snapshot');
  end if;

  if coalesce(v_row ->> 'workspace_id', v_default_workspace) is distinct from
     coalesce(v_item.workspace_id::text, v_default_workspace) then
    return jsonb_build_object('ok', false, 'reason', 'workspace_mismatch');
  end if;

  -- Explicitly bind saved loan history to the validated parent. The workspace
  -- guard checks this too, but a crafted snapshot must be rejected before any
  -- business write even when this function's owner can bypass ordinary RLS.
  if v_item.entity_type = 'finance_record' then
    for v_child in
      select value
        from jsonb_array_elements(
          coalesce(v_children -> 'repayment_schedule', '[]'::jsonb)
          || coalesce(v_children -> 'finance_payments', '[]'::jsonb)
          || coalesce(v_children -> 'finance_principal_adjustments', '[]'::jsonb)
        )
    loop
      if coalesce(v_child ->> 'workspace_id', v_default_workspace) is distinct from
         coalesce(v_item.workspace_id::text, v_default_workspace)
         or v_child ->> 'finance_record_id' is distinct from v_entity_id::text then
        return jsonb_build_object('ok', false, 'reason', 'workspace_mismatch');
      end if;
    end loop;
  end if;

  case v_item.entity_type
    when 'agent_deactivation' then
      -- The workspace guard already rejects cross-workspace updates; also bind
      -- the target to the validated snapshot workspace for defence in depth.
      update public.agents
         set status = 'active',
             updated_at = now()
       where id = v_entity_id
         and coalesce(workspace_id, '00000000-0000-4000-8000-000000000001'::uuid) =
             coalesce(
               v_item.workspace_id,
               '00000000-0000-4000-8000-000000000001'::uuid
             );

      if not found then
        return jsonb_build_object('ok', false, 'reason', 'no_row_updated');
      end if;

    when 'finance_record' then
      insert into public.finance_records
      select *
        from jsonb_populate_record(null::public.finance_records, v_row)
      on conflict (id) do nothing;

      insert into public.repayment_schedule
      select *
        from jsonb_populate_recordset(
          null::public.repayment_schedule,
          coalesce(v_children -> 'repayment_schedule', '[]'::jsonb)
        )
      on conflict (id) do nothing;

      -- Payment INSERT triggers only validate each saved transition, so
      -- historical payments remain valid after the parent is restored at its
      -- final balance. They do not re-apply payments to the parent, and the
      -- relationship guard binds every child to the restored loan's workspace.
      insert into public.finance_payments
      select *
        from jsonb_populate_recordset(
          null::public.finance_payments,
          coalesce(v_children -> 'finance_payments', '[]'::jsonb)
        )
      on conflict (id) do nothing;

      insert into public.finance_principal_adjustments
      select *
        from jsonb_populate_recordset(
          null::public.finance_principal_adjustments,
          coalesce(v_children -> 'finance_principal_adjustments', '[]'::jsonb)
        )
      on conflict (id) do nothing;

    when 'customer' then
      insert into public.customers
      select * from jsonb_populate_record(null::public.customers, v_row)
      on conflict (id) do nothing;

    when 'agent' then
      insert into public.agents
      select * from jsonb_populate_record(null::public.agents, v_row)
      on conflict (id) do nothing;

    when 'category' then
      insert into public.collection_categories
      select *
        from jsonb_populate_record(null::public.collection_categories, v_row)
      on conflict (id) do nothing;

    when 'assignment' then
      insert into public.category_agent_assignments
      select *
        from jsonb_populate_record(null::public.category_agent_assignments, v_row)
      on conflict (id) do nothing;

    when 'settlement' then
      insert into public.agent_settlements
      select *
        from jsonb_populate_record(null::public.agent_settlements, v_row)
      on conflict (id) do nothing;

    else
      return jsonb_build_object('ok', false, 'reason', 'unsupported_entity_type');
  end case;

  delete from public.recycle_bin where id = p_item_id;

  return jsonb_build_object(
    'ok', true,
    'entity_type', v_item.entity_type,
    'entity_id', v_item.entity_id,
    'label', v_item.entity_label
  );
end;
$$;

revoke all on function public.finance_recycle_bin_restore(bigint) from public, anon;
grant execute on function public.finance_recycle_bin_restore(bigint) to authenticated;

notify pgrst, 'reload schema';

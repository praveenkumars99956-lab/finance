-- Agent-scoped Auto Finance access.
-- Agents may read and update only recovery cases assigned to them, attach
-- events, capture documents for those vehicles, and view linked penalties.
-- Admin access is unchanged (every guard short-circuits for non-agents).

begin;

-- Resolve the active agent row for the signed-in auth user. SECURITY DEFINER
-- avoids recursively evaluating RLS on public.agents inside other policies.
create or replace function public.current_auto_agent_id()
returns bigint
language sql
stable
security definer
set search_path = public, auth
as $$
  select a.id
  from public.agents a
  where a.auth_user_id = auth.uid()
    and lower(coalesce(a.status, '')) = 'active'
  order by a.id
  limit 1
$$;

comment on function public.current_auto_agent_id() is
  'Active agent id for the current session, used to scope Auto Finance agent work.';

revoke all on function public.current_auto_agent_id() from public, anon;
grant execute on function public.current_auto_agent_id() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Recovery cases: existing workspace policies stay; these add agent scoping.
-- ---------------------------------------------------------------------------
drop policy if exists auto_recovery_cases_agent_update on public.auto_recovery_cases;
create policy auto_recovery_cases_agent_update
on public.auto_recovery_cases for update to authenticated
using (
  public.current_user_role() = 'agent'
  and assigned_agent_id = public.current_auto_agent_id()
)
with check (
  public.current_user_role() = 'agent'
  and assigned_agent_id = public.current_auto_agent_id()
);

drop policy if exists auto_recovery_cases_agent_assigned_guard on public.auto_recovery_cases;
create policy auto_recovery_cases_agent_assigned_guard
on public.auto_recovery_cases as restrictive for all to authenticated
using (
  public.current_user_role() <> 'agent'
  or assigned_agent_id = public.current_auto_agent_id()
)
with check (
  public.current_user_role() <> 'agent'
  or assigned_agent_id = public.current_auto_agent_id()
);

-- ---------------------------------------------------------------------------
-- Recovery events: agents append audit trail entries to their own cases.
-- ---------------------------------------------------------------------------
drop policy if exists auto_recovery_events_agent_insert on public.auto_recovery_events;
create policy auto_recovery_events_agent_insert
on public.auto_recovery_events for insert to authenticated
with check (
  public.current_user_role() = 'agent'
  and exists (
    select 1 from public.auto_recovery_cases c
    where c.id = case_id
      and c.assigned_agent_id = public.current_auto_agent_id()
  )
);

drop policy if exists auto_recovery_events_agent_guard on public.auto_recovery_events;
create policy auto_recovery_events_agent_guard
on public.auto_recovery_events as restrictive for all to authenticated
using (
  public.current_user_role() <> 'agent'
  or exists (
    select 1 from public.auto_recovery_cases c
    where c.id = case_id
      and c.assigned_agent_id = public.current_auto_agent_id()
  )
)
with check (
  public.current_user_role() <> 'agent'
  or exists (
    select 1 from public.auto_recovery_cases c
    where c.id = case_id
      and c.assigned_agent_id = public.current_auto_agent_id()
  )
);

-- ---------------------------------------------------------------------------
-- Vehicles and penalties: agents see only context for assigned recovery work.
-- ---------------------------------------------------------------------------
drop policy if exists auto_vehicles_agent_assigned_guard on public.auto_vehicles;
create policy auto_vehicles_agent_assigned_guard
on public.auto_vehicles as restrictive for select to authenticated
using (
  public.current_user_role() <> 'agent'
  or exists (
    select 1 from public.auto_recovery_cases c
    where c.assigned_agent_id = public.current_auto_agent_id()
      and c.vehicle_id = id
  )
);

drop policy if exists auto_penalty_ledger_agent_assigned_guard on public.auto_penalty_ledger;
create policy auto_penalty_ledger_agent_assigned_guard
on public.auto_penalty_ledger as restrictive for select to authenticated
using (
  public.current_user_role() <> 'agent'
  or exists (
    select 1 from public.auto_recovery_cases c
    where c.assigned_agent_id = public.current_auto_agent_id()
      and (
        c.vehicle_id = auto_penalty_ledger.vehicle_id
        or c.finance_record_id = auto_penalty_ledger.finance_record_id
      )
  )
);

-- ---------------------------------------------------------------------------
-- Documents and penalty links: agent capture is limited to assigned vehicles.
-- ---------------------------------------------------------------------------
drop policy if exists auto_verification_documents_agent_assigned_guard on public.auto_verification_documents;
create policy auto_verification_documents_agent_assigned_guard
on public.auto_verification_documents as restrictive for all to authenticated
using (
  public.current_user_role() <> 'agent'
  or exists (
    select 1 from public.auto_recovery_cases c
    where c.assigned_agent_id = public.current_auto_agent_id()
      and c.vehicle_id = auto_verification_documents.vehicle_id
  )
)
with check (
  public.current_user_role() <> 'agent'
  or exists (
    select 1 from public.auto_recovery_cases c
    where c.assigned_agent_id = public.current_auto_agent_id()
      and c.vehicle_id = auto_verification_documents.vehicle_id
  )
);

drop policy if exists auto_cease_penalty_links_agent_assigned_guard on public.auto_cease_penalty_links;
create policy auto_cease_penalty_links_agent_assigned_guard
on public.auto_cease_penalty_links as restrictive for all to authenticated
using (
  public.current_user_role() <> 'agent'
  or exists (
    select 1 from public.auto_recovery_cases c
    where c.assigned_agent_id = public.current_auto_agent_id()
      and c.id = auto_cease_penalty_links.recovery_case_id
  )
)
with check (
  public.current_user_role() <> 'agent'
  or exists (
    select 1 from public.auto_recovery_cases c
    where c.assigned_agent_id = public.current_auto_agent_id()
      and c.id = auto_cease_penalty_links.recovery_case_id
  )
);

-- Storage guard: agent files must live under <workspace>/<assigned vehicle>/...
drop policy if exists "Auto finance docs agent assigned guard" on storage.objects;
create policy "Auto finance docs agent assigned guard"
on storage.objects as restrictive for all to authenticated
using (
  bucket_id <> 'auto-finance-documents'
  or public.current_user_role() <> 'agent'
  or exists (
    select 1 from public.auto_recovery_cases c
    where c.assigned_agent_id = public.current_auto_agent_id()
      and (storage.foldername(name))[1] = c.workspace_id::text
      and (storage.foldername(name))[2] = c.vehicle_id::text
  )
)
with check (
  bucket_id <> 'auto-finance-documents'
  or public.current_user_role() <> 'agent'
  or exists (
    select 1 from public.auto_recovery_cases c
    where c.assigned_agent_id = public.current_auto_agent_id()
      and (storage.foldername(name))[1] = c.workspace_id::text
      and (storage.foldername(name))[2] = c.vehicle_id::text
  )
);

notify pgrst, 'reload schema';

commit;

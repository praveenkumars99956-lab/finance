-- Admin Settlement History delete support.
--
-- The restrictive finance_workspace_isolation_guard policy from
-- 20261101100000_add_admin_workspaces.sql still applies to this permissive
-- policy, so admins can only delete rows in their active workspace.

grant delete on public.agent_settlements to authenticated;

drop policy if exists "Admins can delete agent settlements" on public.agent_settlements;

create policy "Admins can delete agent settlements" on public.agent_settlements
  for delete to authenticated
  using (public.current_user_role() = 'admin');

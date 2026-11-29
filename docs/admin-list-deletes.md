# Admin list delete controls

The admin screens expose explicit destructive controls in their row action
cells:

| Screen | Route | Control | Behavior |
|---|---|---|---|
| Agent List | `/agents` | `Delete` for all rows | Soft-deactivates login-backed agents; hard-deletes legacy rows. |
| Assignment List | `/assignments` | `Delete` | Confirms, hard-deletes the assignment, reloads, audits, and notifies. |
| Settlement History | `/settlements` | `Delete` | Confirms, hard-deletes the settlement row, reloads totals/history, audits, and notifies. |

All three controls use `.record-payment-button` for the same size and spacing
as `Edit`, plus `.table-delete-button` for the destructive colors.

On Agent List the visible label and accessible name are `Delete` for every row.
Agents with `auth_user_id` are still soft-deactivated because removing the auth
user and profile would require separate cleanup; legacy agents are hard-deleted.

## Settlement delete contract

`deleteAgentSettlement` in
`frontend/src/services/agentSettlementDelete.js` intentionally performs a
direct authenticated Supabase delete. Settlements are not part of the offline
replay allowlist, so a queued delete would never reach the server.

The service:

1. Reads the translated confirmation from `confirmDeleteSettlement`.
2. Calls `agent_settlements.delete().eq('id', ...).select('id').maybeSingle()`.
3. Treats an error or a missing returned row as failure and shows
   `settlementDeleteFailed`.
4. Writes `agent_settlement.deleted` via `writeAuditLog` with the agent id,
   settlement date, and collected amount in `details`.
5. Invokes `onDeleted`, which reloads both Settlement History and the selected
   agent totals.
6. Shows `settlementDeletedSuccessfully`.

A successful delete is the only path that writes an audit entry or reloads the
page. Cancellation and failures leave the row unchanged.

## Database requirement

Apply `supabase/migrations/20261129150000_add_agent_settlement_delete_policy.sql`
with `supabase db push` before using the button. It grants `DELETE` to
`authenticated` and adds an admin-only permissive policy. The restrictive
`finance_workspace_isolation_guard` policy still confines the delete to the
caller's active workspace.

## Verification

```bash
cd frontend
npm run lint
npm test
npm run test:e2e
npm run build
```

`agentSettlementDelete.test.js` covers cancellation, success plus audit and
reload, a Supabase error, and a zero-row result. `full-app.spec.js` asserts that
`/agents`, `/assignments`, and `/settlements` expose a visible delete control
when rows are available.

# Admin Recycle Bin

The Recycle Bin (`/recycle-bin`) holds a snapshot of every admin deletion so
the item can be restored or permanently removed later. It is admin-only and
workspace-scoped, like the other admin screens.

## How snapshots are created

Snapshots are created by database triggers, inside the same transaction as the
destructive action:

- `BEFORE DELETE` triggers on all six admin-managed tables copy the
  authoritative `OLD` row into `public.recycle_bin`.
- An `AFTER UPDATE OF status` trigger on `agents` captures an explicit
  active → inactive transition (login-backed agents are soft-deactivated).
- If the snapshot insert fails, the delete or deactivation is rolled back. If
  the business delete fails, no snapshot is left behind.

Loan snapshots also include `repayment_schedule`, `finance_payments`, and
`finance_principal_adjustments`, because those rows cascade with the parent.

Covered actions:

| Screen | Entity | Delete behaviour |
|---|---|---|
| Daily / Weekly / Monthly / Interest-only | `finance_record` | Hard delete + cascaded history snapshot |
| Customers | `customer` | Hard delete (online or queued offline) |
| Agents (with login) | `agent_deactivation` | Soft deactivate; Restore sets status back to active |
| Agents (legacy) | `agent` | Hard delete |
| Collection Categories | `category` | Hard delete |
| Agent Assignments | `assignment` | Hard delete |
| Settlement History | `settlement` | Hard delete, with the existing audit log |

## Restore and purge

- **Restore** calls `finance_recycle_bin_restore`, which locks the snapshot,
  re-inserts the saved row into its original table (or reactivates a deactivated
  agent), restores loan history rows, and removes the bin entry in one
  transaction. The client then writes a `recycle_bin.restored` audit log. Rows
  that already exist are left untouched, so a retry cannot overwrite newer
  balances or history, and a concurrent restore or purge cannot leave a
  committed business change behind. The RPC also rejects a snapshot whose saved
  business row or loan history rows belong to a different workspace before
  making any write, and binds every saved history row to its restored loan.
- **Delete forever** removes the snapshot and writes a `recycle_bin.purged`
  audit log. It cannot be undone.
- Both actions ask for confirmation first. The listing uses keyset pagination so
  snapshots beyond the default 1,000-row response limit remain reachable even if
  an earlier row is purged between page requests.

## Migration and security

Apply these migrations before using the screen:

1. `supabase/migrations/20261130160000_add_recycle_bin.sql` — table, index,
   workspace trigger, RLS policies, grants.
2. `supabase/migrations/20261130170000_atomic_recycle_bin_capture.sql` —
   RLS enablement plus the atomic capture triggers.
3. `supabase/migrations/20261130180000_atomic_recycle_bin_restore.sql` — the
   admin-only atomic restore RPC.

RLS is enabled on `recycle_bin`. Admin-only select/insert/delete policies and
the restrictive workspace isolation guard control access. The offline outbox
allowlists in `backend/src/routes/sync.js` and
`frontend/src/services/offlineSync.js` include `recycle_bin: insert`; the
`finance_records: insert` rule is unchanged. Offline customer deletes need no
separate snapshot mutation because the replayed delete fires the capture
trigger on the server.

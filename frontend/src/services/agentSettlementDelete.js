import { writeAuditLog } from './auditLog'
import { supabase } from './supabase'

/**
 * Hard-delete one row from admin Settlement History.
 *
 * Settlements are not part of the offline replay allowlist, so this must be a
 * direct authenticated Supabase delete. The returned row confirms RLS allowed
 * the operation instead of silently affecting zero rows.
 *
 * @returns {Promise<boolean>} true only when the row was actually deleted.
 */
export async function deleteAgentSettlement({
  settlement,
  t,
  notify,
  onDeleted
}) {
  if (!settlement?.id) return false

  const agentName =
    settlement.agents?.full_name ||
    settlement.agent_name ||
    t('agent')
  const settlementDate =
    settlement.settlement_date || '-'

  const confirmed = window.confirm(
    t('confirmDeleteSettlement', {
      agentName,
      date: settlementDate
    })
  )

  if (!confirmed) return false

  // A database trigger snapshots the authoritative settlement row inside the
  // same transaction as this delete.
  const { data, error } = await supabase
    .from('agent_settlements')
    .delete()
    .eq('id', settlement.id)
    .select('id')
    .maybeSingle()

  if (error) {
    console.error('SETTLEMENT DELETE ERROR:', error)
    notify(
      t('settlementDeleteFailed', {
        message: error.message || t('tryAgain')
      }),
      'error'
    )
    return false
  }

  if (!data?.id) {
    notify(
      t('settlementDeleteFailed', {
        message: t('tryAgain')
      }),
      'error'
    )
    return false
  }

  await writeAuditLog({
    action: 'agent_settlement.deleted',
    entityType: 'agent_settlement',
    entityId: settlement.id,
    details: {
      agentId: settlement.agent_id || settlement.agents?.id || null,
      settlementDate: settlement.settlement_date || null,
      totalCollected: Number(settlement.total_collected || 0)
    }
  })

  if (typeof onDeleted === 'function') {
    await onDeleted()
  }

  notify(t('settlementDeletedSuccessfully'), 'success')
  return true
}

import { writeAuditLog } from './auditLog'
import { supabase } from './supabase'

/**
 * Delete a finance record from an admin live list.
 *
 * Record deletion is intentionally a direct Supabase delete: finance records
 * are not part of the offline replay allowlist, so a queued delete would never
 * be applied and would silently diverge from the server.
 *
 * @returns {Promise<boolean>} true only when the row was actually deleted.
 */
export async function deleteFinanceRecord({
  loan,
  t,
  notify,
  onDeleted
}) {
  if (!loan?.id) return false

  const customerName =
    loan.customer?.full_name || loan.name || '-'
  const financeId = loan.finance_id || `#${loan.id}`

  const confirmed = window.confirm(
    t('confirmDeleteLoan', { financeId, customerName })
  )

  if (!confirmed) return false

  // A database trigger snapshots the authoritative row, schedule, and payment
  // history inside the same transaction as this delete.
  const { error } = await supabase
    .from('finance_records')
    .delete()
    .eq('id', loan.id)

  if (error) {
    console.error('FINANCE RECORD DELETE ERROR:', error)
    notify(
      t('loanDeleteFailed', {
        message: error.message || String(error)
      }),
      'error'
    )
    return false
  }

  await writeAuditLog({
    action: 'finance_record.deleted',
    entityType: 'finance_record',
    entityId: loan.id,
    details: {
      financeId: loan.finance_id || null,
      customerName,
      financeType: loan.finance_type || null
    }
  })

  if (typeof onDeleted === 'function') {
    await onDeleted()
  }

  notify(t('loanDeletedSuccessfully'), 'success')
  return true
}

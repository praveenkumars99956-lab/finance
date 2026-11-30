import { supabase } from './supabase'
import { normalizeFinanceType } from '../utils/financeType'
import {
  getInterestOnlyBalance,
  getInterestOnlyInterestDue
} from './interestOnly'

/**
 * One place for balance semantics shared by admin and agent screens.
 *
 * Interest-only balances must include the posted payment/adjustment ledger.
 * Callers that do not load the ledger keep using the stored `pending` value so
 * a list page never inflates a loan back to its original principal.
 */
export function isInterestOnlyFinance(record) {
  return normalizeFinanceType(record?.finance_type) === 'interest_only'
}

export function getBalanceForDate(record, paymentDate, payments, adjustments) {
  if (!record) return 0

  if (
    isInterestOnlyFinance(record) &&
    Array.isArray(payments)
  ) {
    return getInterestOnlyBalance(
      record,
      paymentDate,
      payments,
      adjustments
    )
  }

  return Math.max(Number(record.pending || 0), 0)
}

export function getInterestDueForDate(record, paymentDate, payments, adjustments) {
  if (!record) return 0

  if (
    isInterestOnlyFinance(record) &&
    Array.isArray(payments)
  ) {
    return getInterestOnlyInterestDue(
      record,
      paymentDate,
      payments,
      adjustments
    )
  }

  return getBalanceForDate(record, paymentDate, payments, adjustments)
}

/** Interest-only loans limit collections to interest, not principal. */
export function getPaymentLimitForDate(record, paymentDate, payments, adjustments) {
  if (isInterestOnlyFinance(record)) {
    return Math.max(
      getInterestDueForDate(record, paymentDate, payments, adjustments),
      0
    )
  }

  return Math.max(
    getBalanceForDate(record, paymentDate, payments, adjustments),
    0
  )
}

export function getStoredOutstanding(record) {
  return Math.max(Number(record?.pending || 0), 0)
}

export function sumStoredOutstanding(records) {
  return (records || []).reduce(
    (total, record) => total + getStoredOutstanding(record),
    0
  )
}

function localDateKey(date) {
  const value = date instanceof Date ? new Date(date) : new Date()
  const year = value.getFullYear()
  const month = String(value.getMonth() + 1).padStart(2, '0')
  const day = String(value.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/**
 * Overdue is a due-date fact with the workspace grace period applied.
 * `finance_account_status.is_overdue` wins when it is available; the local
 * calculation exists only for projects where that view is unavailable.
 */
export function getOverdueStatus(record, graceDays = 0, authoritativeFlag, now = new Date()) {
  if (typeof authoritativeFlag === 'boolean') {
    return authoritativeFlag ? 'overdue' : 'pending'
  }

  if (typeof record?.is_overdue === 'boolean') {
    return record.is_overdue ? 'overdue' : 'pending'
  }

  const dueDateKey = String(record?.next_due_date || '').slice(0, 10)
  if (!dueDateKey) return 'pending'

  const dueDate = new Date(`${dueDateKey}T00:00:00`)
  if (Number.isNaN(dueDate.getTime())) return 'pending'

  const today = new Date(`${localDateKey(now)}T00:00:00`)
  const graceLimit = new Date(dueDate)
  const days = Number(graceDays)
  graceLimit.setDate(
    graceLimit.getDate() + (Number.isFinite(days) ? Math.max(days, 0) : 0)
  )

  return today > graceLimit ? 'overdue' : 'pending'
}

export function isOverdue(record, graceDays = 0, authoritativeFlag, now = new Date()) {
  return getOverdueStatus(record, graceDays, authoritativeFlag, now) === 'overdue'
}

/** Load the DB-owned overdue flag so every surface agrees on grace-day logic. */
export async function loadOverdueFlags() {
  const { data, error } = await supabase
    .from('finance_account_status')
    .select('id, is_overdue')

  if (error) {
    console.error('Unable to load finance account status:', error)
    return { flags: {}, error }
  }

  return {
    flags: Object.fromEntries(
      (data || []).map((row) => [
        String(row.id),
        Boolean(row.is_overdue)
      ])
    ),
    error: null
  }
}

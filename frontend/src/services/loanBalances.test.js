import { describe, expect, it, vi } from 'vitest'

vi.mock('./supabase', () => ({
  supabase: {
    from: vi.fn()
  }
}))

import { supabase } from './supabase'
import {
  getBalanceForDate,
  getInterestDueForDate,
  getOverdueStatus,
  getPaymentLimitForDate,
  getStoredOutstanding,
  isOverdue,
  loadOverdueFlags,
  sumStoredOutstanding
} from './loanBalances'

const interestOnlyLoan = {
  finance_type: 'interest_only',
  original_principal: 30000,
  principal_amount: 30000,
  amount: 30000,
  pending: 30000,
  interest_rate: 12,
  entry_date: '2024-01-01'
}

const interestPayment = {
  payment_date: '2024-01-15',
  created_at: '2024-01-15T10:00:00Z',
  payment_amount: 1000,
  interest_payment: 1000,
  principal_payment: 0
}

describe('loanBalances.js', () => {
  describe('date-aware balances', () => {
    it('replays the ledger for interest-only loans when payments are supplied', () => {
      // 30 days interest = 3600, less the 1000 interest payment.
      expect(
        getBalanceForDate(
          interestOnlyLoan,
          '2024-01-31',
          [interestPayment],
          []
        )
      ).toBe(32600)
    })

    it('uses stored pending when the ledger is not loaded', () => {
      expect(
        getBalanceForDate(
          interestOnlyLoan,
          '2024-01-31',
          undefined,
          undefined
        )
      ).toBe(30000)
    })

    it('limits interest-only collections to interest due, not total balance', () => {
      const interestDue = getInterestDueForDate(
        interestOnlyLoan,
        '2024-01-31',
        [interestPayment],
        []
      )
      const limit = getPaymentLimitForDate(
        interestOnlyLoan,
        '2024-01-31',
        [interestPayment],
        []
      )

      expect(interestDue).toBe(2600)
      expect(limit).toBe(2600)
      expect(limit).toBeLessThan(
        getBalanceForDate(
          interestOnlyLoan,
          '2024-01-31',
          [interestPayment],
          []
        )
      )
    })

    it('uses pending as the payment limit for scheduled loans', () => {
      const loan = { finance_type: 'weekly', pending: 4500 }
      expect(
        getPaymentLimitForDate(loan, '2024-01-31', [], [])
      ).toBe(4500)
    })
  })

  describe('stored outstanding totals', () => {
    it('ignores negative pending values and sums safely', () => {
      const records = [
        { pending: 1000 },
        { pending: -25 },
        { pending: null }
      ]

      expect(getStoredOutstanding(records[1])).toBe(0)
      expect(sumStoredOutstanding(records)).toBe(1000)
    })
  })

  describe('overdue semantics', () => {
    const now = new Date('2024-01-05T12:00:00Z')

    it('uses the DB-owned flag when supplied', () => {
      const record = { next_due_date: '2024-01-01' }
      expect(
        getOverdueStatus(record, 10, false, now)
      ).toBe('pending')
      expect(
        getOverdueStatus(record, 0, true, now)
      ).toBe('overdue')
      expect(
        isOverdue(record, 10, false, now)
      ).toBe(false)
    })

    it('uses the view flag embedded on the record', () => {
      expect(
        getOverdueStatus(
          { next_due_date: '2024-01-01', is_overdue: true },
          10,
          undefined,
          now
        )
      ).toBe('overdue')
    })

    it('falls back to due date plus grace days', () => {
      const record = { next_due_date: '2024-01-01' }
      expect(
        getOverdueStatus(record, 2, undefined, now)
      ).toBe('overdue')
      expect(
        getOverdueStatus(record, 5, undefined, now)
      ).toBe('pending')
    })
  })

  describe('loadOverdueFlags', () => {
    it('maps finance status rows by id', async () => {
      const query = {
        select: vi.fn(() => query),
        then: (resolve, reject) => Promise.resolve({
          data: [
            { id: 'a', is_overdue: true },
            { id: 'b', is_overdue: false }
          ],
          error: null
        }).then(resolve, reject)
      }

      supabase.from.mockReturnValueOnce(query)

      const result = await loadOverdueFlags()

      expect(supabase.from).toHaveBeenCalledWith(
        'finance_account_status'
      )
      expect(query.select).toHaveBeenCalledWith('id, is_overdue')
      expect(result).toEqual({
        flags: { a: true, b: false },
        error: null
      })
    })
  })
})

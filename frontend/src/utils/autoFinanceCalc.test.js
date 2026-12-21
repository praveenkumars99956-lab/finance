import { describe, expect, it } from 'vitest'
import {
  buildDepreciationSchedule,
  buildFlexibleRepaymentSchedule,
  calculateCommission,
  calculateLtv,
  canTransitionNoc,
  canTransitionRecovery,
  computePenalty
} from './autoFinanceCalc'

describe('autoFinanceCalc', () => {
  it('calculates LTV and risk band', () => {
    expect(calculateLtv({ vehicleValue: 100000, loanAmount: 80000, downPayment: 5000 })).toMatchObject({
      financedAmount: 75000,
      ltvRatio: 75,
      riskBand: 'low'
    })
    expect(calculateLtv({ vehicleValue: 100000, loanAmount: 90000 }).riskBand).toBe('medium')
    expect(calculateLtv({ vehicleValue: 100000, loanAmount: 95000 }).riskBand).toBe('high')
  })

  it('returns zero LTV when vehicle value is missing (no divide-by-zero)', () => {
    expect(calculateLtv({ vehicleValue: 0, loanAmount: 50000 }).ltvRatio).toBe(0)
  })

  it('builds straight-line depreciation schedule', () => {
    const rows = buildDepreciationSchedule({ method: 'straight_line', basisValue: 12000, residualValue: 2000, periods: 10, startDate: '2026-01-15' })
    expect(rows).toHaveLength(10)
    expect(rows[0].openingValue).toBe(12000)
    expect(rows[0].depreciationAmount).toBe(1000)
    expect(rows[9].closingValue).toBe(2000)
  })

  it('builds reducing-balance depreciation schedule', () => {
    const rows = buildDepreciationSchedule({ method: 'reducing_balance', basisValue: 10000, residualValue: 0, ratePercent: 10, periods: 3 })
    expect(rows[0].depreciationAmount).toBe(1000)
    expect(rows[1].openingValue).toBe(9000)
    expect(rows[1].depreciationAmount).toBe(900)
  })

  it('computes penalties with grace/cap', () => {
    expect(computePenalty({ calcType: 'percent_per_day', value: 1, daysOverdue: 12, baseAmount: 1000, graceDays: 2 })).toMatchObject({
      effectiveDays: 10,
      penaltyAmount: 100
    })
    expect(computePenalty({ calcType: 'flat', value: 500, daysOverdue: 1, baseAmount: 1000, capAmount: 200 }).penaltyAmount).toBe(200)
    expect(computePenalty({ calcType: 'flat', value: 500, daysOverdue: 0, baseAmount: 1000 }).penaltyAmount).toBe(0)
  })

  it('calculates monthly commission (e.g. 2000 per lakh)', () => {
    const result = calculateCommission({ principal: 300000, ratePerLakh: 2000, installments: 12 })
    expect(result.commissionAmount).toBe(6000)
    expect(result.installmentAmount).toBe(25500)
  })

  it('builds a flexible repayment schedule with a balloon installment', () => {
    const rows = buildFlexibleRepaymentSchedule({
      principal: 120000,
      interestRate: 10,
      installments: 3,
      balloonAmount: 20000,
      scheduleType: 'monthly',
      startDate: '2026-01-15'
    })
    expect(rows).toHaveLength(4)
    expect(rows[0]).toMatchObject({ installmentNumber: 1, dueDate: '2026-01-15', dueAmount: 44000, paymentStatus: 'pending' })
    expect(rows[2].dueDate).toBe('2026-03-15')
    expect(rows[3]).toMatchObject({ installmentNumber: 4, dueAmount: 20000, paymentStatus: 'pending' })
  })

  it('guards workflow transitions', () => {
    expect(canTransitionNoc('draft', 'requested')).toBe(true)
    expect(canTransitionNoc('issued', 'approved')).toBe(false)
    expect(canTransitionRecovery('open', 'field_visit')).toBe(true)
    expect(canTransitionRecovery('closed', 'open')).toBe(false)
  })
})

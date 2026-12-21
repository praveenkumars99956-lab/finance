/**
 * Pure Auto Finance calculations (no side effects).
 * Used by UI and future RPC/job parity checks.
 */

export function roundMoney(value) {
  const n = Number(value || 0)
  return Math.round((n + Number.EPSILON) * 100) / 100
}

export function calculateLtv({ vehicleValue, loanAmount, downPayment = 0 }) {
  const value = Math.max(0, Number(vehicleValue) || 0)
  const loan = Math.max(0, Number(loanAmount) || 0)
  const down = Math.max(0, Number(downPayment) || 0)
  const financed = Math.max(0, loan - down)
  const ratio = value > 0 ? (financed / value) * 100 : 0
  const ltvRatio = Math.round((ratio + Number.EPSILON) * 10000) / 10000
  let riskBand = 'low'
  if (ltvRatio > 90) riskBand = 'high'
  else if (ltvRatio > 75) riskBand = 'medium'
  return {
    vehicleValue: roundMoney(value),
    loanAmount: roundMoney(loan),
    downPayment: roundMoney(down),
    financedAmount: roundMoney(financed),
    ltvRatio,
    riskBand
  }
}

export function buildDepreciationSchedule({
  method = 'straight_line',
  basisValue,
  residualValue = 0,
  ratePercent = 0,
  periods = 12,
  startDate
}) {
  const basis = Math.max(0, Number(basisValue) || 0)
  const residual = Math.min(basis, Math.max(0, Number(residualValue) || 0))
  const count = Math.max(1, Math.floor(Number(periods) || 1))
  const rate = Math.max(0, Number(ratePercent) || 0)
  const rows = []
  let opening = basis
  const start = startDate ? new Date(startDate) : null

  for (let i = 1; i <= count; i += 1) {
    let depreciation
    if (method === 'reducing_balance') {
      depreciation = opening * (rate / 100)
    } else {
      // straight_line (default) / manual fallback
      depreciation = (basis - residual) / count
    }
    depreciation = roundMoney(Math.max(0, Math.min(depreciation, opening - residual)))
    const closing = roundMoney(Math.max(residual, opening - depreciation))
    const periodStart = start ? new Date(start.getFullYear(), start.getMonth() + (i - 1), start.getDate()) : null
    const periodEnd = start ? new Date(start.getFullYear(), start.getMonth() + i, 0) : null
    rows.push({
      period: i,
      periodStart: periodStart ? periodStart.toISOString().slice(0, 10) : null,
      periodEnd: periodEnd ? periodEnd.toISOString().slice(0, 10) : null,
      openingValue: roundMoney(opening),
      depreciationAmount: depreciation,
      closingValue: closing
    })
    opening = closing
    if (opening <= residual) {
      // fill remaining periods with zero movement for predictability
      // (no-op; loop continues)
    }
  }
  return rows
}

export function computePenalty({ calcType = 'flat', value = 0, daysOverdue = 0, baseAmount = 0, graceDays = 0, capAmount = null }) {
  const days = Math.max(0, Math.floor(Number(daysOverdue) || 0))
  const grace = Math.max(0, Math.floor(Number(graceDays) || 0))
  const effectiveDays = Math.max(0, days - grace)
  const base = Math.max(0, Number(baseAmount) || 0)
  const v = Math.max(0, Number(value) || 0)
  let penalty
  if (effectiveDays <= 0) {
    penalty = 0
  } else if (calcType === 'percent_per_day') {
    penalty = base * (v / 100) * effectiveDays
  } else if (calcType === 'percent_of_due') {
    penalty = base * (v / 100)
  } else {
    penalty = v
  }
  penalty = roundMoney(Math.max(0, penalty))
  const cap = capAmount == null || capAmount === '' ? null : Math.max(0, Number(capAmount) || 0)
  const cappedPenalty = cap == null ? penalty : roundMoney(Math.min(penalty, cap))
  return {
    daysOverdue: days,
    graceDays: grace,
    effectiveDays,
    baseAmount: roundMoney(base),
    penaltyAmount: cappedPenalty,
    uncappedPenaltyAmount: penalty,
    capped: cap != null && penalty > cap
  }
}

export function buildFlexibleRepaymentSchedule({
  principal = 0,
  interestRate = 0,
  installments = 12,
  balloonAmount = 0,
  scheduleType = 'monthly',
  startDate,
  installmentAmount
}) {
  const p = Math.max(0, Number(principal) || 0)
  const rate = Math.max(0, Number(interestRate) || 0)
  const count = Math.max(1, Math.floor(Number(installments) || 1))
  const balloon = Math.max(0, Number(balloonAmount) || 0)
  const totalInterest = roundMoney(p * (rate / 100))
  const total = roundMoney(p + totalInterest + balloon)
  const fixed = installmentAmount == null || installmentAmount === '' ? null : Math.max(0, Number(installmentAmount) || 0)
  const baseAmount = roundMoney(fixed == null ? ((total - balloon) / count) : fixed)
  const start = startDate ? new Date(`${startDate}T00:00:00Z`) : new Date()
  const rows = []
  let running = 0

  for (let i = 1; i <= count; i += 1) {
    let due = new Date(start)
    if (scheduleType === 'daily') due = new Date(start.getTime() + (i - 1) * 86400000)
    else if (scheduleType === 'weekly') due = new Date(start.getTime() + (i - 1) * 7 * 86400000)
    else if (scheduleType === 'monthly' || scheduleType === 'custom' || scheduleType === 'balloon' || scheduleType === 'step_up' || scheduleType === 'step_down') {
      due = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + (i - 1), start.getUTCDate()))
    }
    let amount = baseAmount
    if (scheduleType === 'step_up') amount = roundMoney(baseAmount * (1 + (i - 1) * 0.05))
    if (scheduleType === 'step_down') amount = roundMoney(baseAmount * (1 - (i - 1) * 0.03))
    if (i === count && fixed == null) amount = roundMoney(Math.max(0, total - balloon - running))
    amount = roundMoney(Math.max(0, amount))
    running = roundMoney(running + amount)
    rows.push({
      installmentNumber: i,
      dueDate: due.toISOString().slice(0, 10),
      dueAmount: amount,
      paidAmount: 0,
      paymentStatus: 'pending'
    })
  }
  if (balloon > 0) {
    rows.push({
      installmentNumber: count + 1,
      dueDate: new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + count, start.getUTCDate())).toISOString().slice(0, 10),
      dueAmount: balloon,
      paidAmount: 0,
      paymentStatus: 'pending'
    })
  }
  return rows
}

export function calculateCommission({ principal = 0, ratePerLakh = 2000, installments = 12 } = {}) {
  const p = Math.max(0, Number(principal) || 0)
  const rate = Math.max(0, Number(ratePerLakh) || 0)
  const count = Math.max(1, Math.floor(Number(installments) || 1))
  const commissionAmount = roundMoney((p / 100000) * rate)
  const installmentAmount = roundMoney((p + commissionAmount) / count)
  return {
    principal: roundMoney(p),
    ratePerLakh: roundMoney(rate),
    commissionAmount,
    installments: count,
    installmentAmount
  }
}

export const AUTO_ENDORSEMENT_STATUSES = ['Not Determined', 'Completed', 'Cleared']
export const AUTO_CEASE_STATUSES = ['not_ceased', 'notice_issued', 'ceased', 'released']

export const AUTO_NOC_TRANSITIONS = {
  draft: ['requested', 'cancelled'],
  requested: ['approved', 'rejected', 'cancelled'],
  approved: ['generated', 'cancelled'],
  generated: ['issued', 'cancelled'],
  issued: [],
  rejected: [],
  cancelled: []
}

export function canTransitionNoc(fromStatus, toStatus) {
  const from = String(fromStatus || '').trim().toLowerCase()
  const to = String(toStatus || '').trim().toLowerCase()
  return (AUTO_NOC_TRANSITIONS[from] || []).includes(to)
}

export const AUTO_RECOVERY_TRANSITIONS = {
  open: ['notice_sent', 'field_visit', 'legal', 'recovered', 'settled', 'closed'],
  notice_sent: ['field_visit', 'legal', 'recovered', 'settled', 'closed'],
  field_visit: ['notice_sent', 'legal', 'recovered', 'settled', 'closed'],
  legal: ['recovered', 'settled', 'closed'],
  recovered: ['closed'],
  settled: ['closed'],
  closed: []
}

export function canTransitionRecovery(fromStatus, toStatus) {
  const from = String(fromStatus || '').trim().toLowerCase()
  const to = String(toStatus || '').trim().toLowerCase()
  return (AUTO_RECOVERY_TRANSITIONS[from] || []).includes(to)
}

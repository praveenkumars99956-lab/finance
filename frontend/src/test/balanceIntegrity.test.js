import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = path.dirname(fileURLToPath(import.meta.url))
const frontendRoot = path.resolve(here, '../..')

const readSource = (relativePath) => readFileSync(
  path.join(frontendRoot, relativePath),
  'utf8'
)

const agentCollection = readSource('src/pages/agent/AgentCollection.jsx')
const interestOnlyManage = readSource('src/pages/admin/InterestOnlyManage.jsx')
const daily = readSource('src/pages/admin/Daily.jsx')
const pending = readSource('src/pages/admin/Pending.jsx')
const agentPending = readSource('src/pages/agent/AgentPending.jsx')
const agentSettlement = readSource('src/pages/admin/AgentSettlement.jsx')
const adminDashboard = readSource('src/pages/admin/AdminDashboard.jsx')

describe('balance integrity wiring', () => {
  it('uses one ledger-aware balance path on the collection screen', () => {
    expect(agentCollection).toMatch(
      /from '\.\.\/\.\.\/services\/loanBalances'/
    )
    expect(agentCollection).not.toMatch(
      /from '\.\.\/\.\.\/services\/interestOnly'/
    )
    expect(agentCollection).toMatch(
      /\.from\('finance_principal_adjustments'\)/
    )
    expect(agentCollection).toMatch(
      /getPaymentLimitForDate\([\s\S]{0,200}payments,[\s\S]{0,80}adjustments\s*\)/
    )
    expect(agentCollection).toMatch(
      /getPaymentLimitForDate\([\s\S]{0,160}access\.payments,[\s\S]{0,100}access\.adjustments\s*\)/
    )
  })

  it('uses the shared interest-only balance helpers on the admin screen', () => {
    expect(interestOnlyManage).toMatch(
      /from '\.\.\/\.\.\/services\/loanBalances'/
    )
    expect(interestOnlyManage).not.toMatch(
      /from '\.\.\/\.\.\/services\/interestOnly'/
    )
  })

  it('re-reads and protects Daily loan balances before saving', () => {
    expect(daily).toMatch(
      /finance_has_posted_payments/
    )
    expect(daily).toMatch(
      /const isEditingAtSubmit = Boolean\(editingFinanceId\)/
    )
    expect(daily).toMatch(
      /editingOriginalPaidRef\.current = Number\(loan\.paid \|\| 0\)/
    )
    expect(daily).toMatch(
      /Number\(latestRecord\.paid \|\| 0\)[\s\S]{0,180}editingOriginalPaidRef\.current/
    )
    expect(daily).toMatch(
      /paymentCheck\.hasPayments/
    )
    expect(daily).not.toMatch(
      /dailyLoans\.find\(/
    )
  })

  it('uses the DB-owned overdue flag on pending screens', () => {
    for (const source of [pending, agentPending]) {
      expect(source).toMatch(
        /loadOverdueFlags/
      )
      expect(source).toMatch(
        /overdueFlags\[String\(record\.id\)\]/
      )
    }
  })

  it('delegates settlement math and writes to the RPC service', () => {
    expect(agentSettlement).toMatch(
      /from '\.\.\/\.\.\/services\/agentSettlementMath'/
    )
    expect(agentSettlement).toMatch(
      /loadAgentSettlementTotals\(/
    )
    expect(agentSettlement).toMatch(
      /saveAgentSettlement\(/
    )
    expect(agentSettlement).not.toMatch(
      /\.from\('agent_settlements'\)[\s\S]{0,120}\.insert\(/
    )
  })

  it('shows real dashboard counts instead of fixed placeholders', () => {
    for (const placeholder of [
      '8 Structured Tiers',
      '98.4% Optimal',
      'Q3 Board Ready',
      'Engine v4.8 Active',
      '$892K Authorized'
    ]) {
      expect(adminDashboard).not.toContain(placeholder)
    }

    for (const metric of [
      'categoriesCount',
      'assignmentsCount',
      'auditLogsToday',
      'settlementsCount'
    ]) {
      expect(adminDashboard).toMatch(
        new RegExp(`dashboardMetrics\\?\\.${metric}`)
      )
    }
  })
})

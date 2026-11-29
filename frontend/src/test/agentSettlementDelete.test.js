import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  deleteError: null,
  deletedRow: { id: 7 },
  deleteCalled: false,
  eqArgs: null,
  selectArgs: null
}))

vi.mock('../services/supabase', () => {
  const query = {
    delete: () => {
      h.deleteCalled = true
      return query
    },
    eq: (column, value) => {
      h.eqArgs = [column, value]
      return query
    },
    select: (columns) => {
      h.selectArgs = columns
      return query
    },
    maybeSingle: () =>
      Promise.resolve({
        data: h.deleteError ? null : h.deletedRow,
        error: h.deleteError
      })
  }

  return {
    supabase: {
      from: (table) => {
        if (table !== 'agent_settlements') {
          throw new Error(`Unexpected table: ${table}`)
        }
        return query
      }
    }
  }
})

vi.mock('../services/auditLog', () => ({
  writeAuditLog: vi.fn().mockResolvedValue(undefined)
}))

import { writeAuditLog } from '../services/auditLog'
import { deleteAgentSettlement } from '../services/agentSettlementDelete'

const settlement = {
  id: 7,
  agent_id: 3,
  settlement_date: '2026-11-20',
  total_collected: 1250,
  agents: { id: 3, full_name: 'Stub Agent' }
}

function makeDeps() {
  return {
    settlement,
    t: (key, options) => JSON.stringify({ key, options }),
    notify: vi.fn(),
    onDeleted: vi.fn().mockResolvedValue(undefined)
  }
}

describe('deleteAgentSettlement', () => {
  beforeEach(() => {
    h.deleteError = null
    h.deletedRow = { id: 7 }
    h.deleteCalled = false
    h.eqArgs = null
    h.selectArgs = null
    vi.clearAllMocks()
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true))
  })

  it('does not delete when the confirmation is cancelled', async () => {
    window.confirm.mockReturnValue(false)
    const deps = makeDeps()

    const deleted = await deleteAgentSettlement(deps)

    expect(deleted).toBe(false)
    expect(h.deleteCalled).toBe(false)
    expect(deps.notify).not.toHaveBeenCalled()
    expect(deps.onDeleted).not.toHaveBeenCalled()
  })

  it('deletes the settlement, audits it and reloads the history', async () => {
    const deps = makeDeps()

    const deleted = await deleteAgentSettlement(deps)

    expect(deleted).toBe(true)
    expect(h.deleteCalled).toBe(true)
    expect(h.eqArgs).toEqual(['id', 7])
    expect(h.selectArgs).toBe('id')
    expect(writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'agent_settlement.deleted',
        entityType: 'agent_settlement',
        entityId: 7
      })
    )
    expect(deps.onDeleted).toHaveBeenCalledTimes(1)
    expect(deps.notify).toHaveBeenCalledWith(
      expect.stringContaining('settlementDeletedSuccessfully'),
      'success'
    )
  })

  it('reports a failed delete without auditing or reloading', async () => {
    h.deleteError = { message: 'permission denied' }
    const deps = makeDeps()

    const deleted = await deleteAgentSettlement(deps)

    expect(deleted).toBe(false)
    expect(deps.notify).toHaveBeenCalledWith(
      expect.stringContaining('settlementDeleteFailed'),
      'error'
    )
    expect(writeAuditLog).not.toHaveBeenCalled()
    expect(deps.onDeleted).not.toHaveBeenCalled()
  })

  it('does not audit or reload when no row was returned', async () => {
    h.deletedRow = null
    const deps = makeDeps()

    const deleted = await deleteAgentSettlement(deps)

    expect(deleted).toBe(false)
    expect(deps.notify).toHaveBeenCalledWith(
      expect.stringContaining('settlementDeleteFailed'),
      'error'
    )
    expect(writeAuditLog).not.toHaveBeenCalled()
    expect(deps.onDeleted).not.toHaveBeenCalled()
  })
})

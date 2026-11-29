import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  deleteError: null,
  eqArgs: null,
  deleteCalled: false
}))

vi.mock('../services/supabase', () => {
  const query = {
    delete: () => {
      h.deleteCalled = true
      return query
    },
    eq: (column, value) => {
      h.eqArgs = [column, value]
      return Promise.resolve({ error: h.deleteError })
    }
  }

  return {
    supabase: {
      from: (table) => {
        if (table !== 'finance_records') {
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
import { deleteFinanceRecord } from '../services/financeRecordDelete'

const loan = {
  id: 42,
  finance_id: 'FIN-42',
  finance_type: 'weekly',
  customer: { full_name: 'Stub Customer' }
}

function makeDeps() {
  return {
    loan,
    t: (key, options) => JSON.stringify({ key, options }),
    notify: vi.fn(),
    onDeleted: vi.fn().mockResolvedValue(undefined)
  }
}

describe('deleteFinanceRecord', () => {
  beforeEach(() => {
    h.deleteError = null
    h.eqArgs = null
    h.deleteCalled = false
    vi.clearAllMocks()
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true))
  })

  it('does not delete when the confirmation is cancelled', async () => {
    window.confirm.mockReturnValue(false)
    const deps = makeDeps()

    const deleted = await deleteFinanceRecord(deps)

    expect(deleted).toBe(false)
    expect(h.deleteCalled).toBe(false)
    expect(deps.notify).not.toHaveBeenCalled()
    expect(deps.onDeleted).not.toHaveBeenCalled()
  })

  it('deletes the record, audits it and reloads the list', async () => {
    const deps = makeDeps()

    const deleted = await deleteFinanceRecord(deps)

    expect(deleted).toBe(true)
    expect(h.deleteCalled).toBe(true)
    expect(h.eqArgs).toEqual(['id', 42])
    expect(writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'finance_record.deleted',
        entityType: 'finance_record',
        entityId: 42
      })
    )
    expect(deps.onDeleted).toHaveBeenCalledTimes(1)
    expect(deps.notify).toHaveBeenCalledWith(
      expect.stringContaining('loanDeletedSuccessfully'),
      'success'
    )
  })

  it('reports a failed delete without auditing or reloading', async () => {
    h.deleteError = { message: 'foreign key violation' }
    const deps = makeDeps()

    const deleted = await deleteFinanceRecord(deps)

    expect(deleted).toBe(false)
    expect(deps.notify).toHaveBeenCalledWith(
      expect.stringContaining('loanDeleteFailed'),
      'error'
    )
    expect(writeAuditLog).not.toHaveBeenCalled()
    expect(deps.onDeleted).not.toHaveBeenCalled()
  })
})

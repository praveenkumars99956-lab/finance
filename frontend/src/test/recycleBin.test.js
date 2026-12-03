import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  listError: null,
  listPages: {},
  rpcResult: {
    ok: true,
    entity_type: 'customer',
    entity_id: 'CUS-1',
    label: 'Asha'
  },
  rpcError: null,
  deleteMissing: false,
  purgeError: null,
  operations: []
}))

vi.mock('../services/supabase', () => {
  function query(table) {
    const state = { op: null, match: null, limit: null, filters: [], orders: [] }

    const builder = {
      select() {
        if (!state.op) state.op = 'list'
        return builder
      },
      delete() {
        state.op = 'delete'
        h.operations.push({ table, op: 'delete' })
        return builder
      },
      eq(column, value) {
        state.match = [column, value]
        return builder
      },
      order(column, options) {
        state.orders.push([column, options])
        return builder
      },
      limit(count) {
        state.limit = count
        return builder
      },
      or(filter) {
        state.filters.push(filter)
        return builder
      },
      maybeSingle() {
        if (state.op !== 'delete') return Promise.resolve({ data: null, error: null })
        if (h.deleteMissing) return Promise.resolve({ data: null, error: null })
        const error = h.purgeError
        return Promise.resolve({
          data: error ? null : { id: state.match?.[1] },
          error
        })
      },
      then(resolve, reject) {
        if (state.op === 'list') {
          h.operations.push({
            table,
            op: 'list',
            limit: state.limit,
            filters: state.filters,
            orders: state.orders
          })
          const page = h.listPages[state.filters.length] || []
          return Promise.resolve({ data: page, error: h.listError }).then(resolve, reject)
        }
        return Promise.resolve({ data: null, error: null }).then(resolve, reject)
      }
    }

    return builder
  }

  return {
    supabase: {
      from: query,
      rpc(name, params) {
        h.operations.push({ table: 'rpc', op: name, params })
        return Promise.resolve({ data: h.rpcError ? null : h.rpcResult, error: h.rpcError })
      }
    }
  }
})

vi.mock('../services/auditLog', () => ({
  writeAuditLog: vi.fn().mockResolvedValue(undefined)
}))

import { writeAuditLog } from '../services/auditLog'
import {
  listRecycleItems,
  purgeRecycleItem,
  restoreRecycleItem
} from '../services/recycleBin'

const t = (key, options) => JSON.stringify({ key, options })

const customerItem = {
  id: 6,
  entity_type: 'customer',
  entity_id: 'CUS-1',
  entity_label: 'Asha',
  deleted_at: '2026-11-30T10:00:00.000Z',
  payload: { row: { id: 11, full_name: 'Asha' } }
}

describe('recycleBin service', () => {
  beforeEach(() => {
    h.listError = null
    h.listPages = {}
    h.rpcResult = {
      ok: true,
      entity_type: 'customer',
      entity_id: 'CUS-1',
      label: 'Asha'
    }
    h.rpcError = null
    h.deleteMissing = false
    h.purgeError = null
    h.operations = []
    vi.clearAllMocks()
  })

  it('lists saved items', async () => {
    h.listPages = { 0: [customerItem] }
    const { items, error } = await listRecycleItems()

    expect(error).toBeNull()
    expect(items).toEqual([customerItem])
    expect(h.operations).toEqual([
      expect.objectContaining({
        table: 'recycle_bin',
        op: 'list',
        limit: 1000,
        filters: [],
        orders: [
          ['deleted_at', { ascending: false }],
          ['id', { ascending: false }]
        ]
      })
    ])
  })

  it('fetches all pages beyond the default row limit', async () => {
    const firstPage = Array.from({ length: 1000 }, (_, index) => ({
      ...customerItem,
      id: index + 1,
      deleted_at: '2026-11-30T10:00:00.123456+00:00'
    }))
    h.listPages = { 0: firstPage, 1: [customerItem] }

    const { items, error } = await listRecycleItems()

    expect(error).toBeNull()
    expect(items).toHaveLength(1001)
    expect(items[1000]).toEqual(customerItem)
    expect(h.operations.filter((operation) => operation.op === 'list')).toHaveLength(2)
    expect(h.operations[1].filters).toEqual([
      'deleted_at.lt.2026-11-30T10:00:00.123456Z,and(' +
        'deleted_at.eq.2026-11-30T10:00:00.123456Z,id.lt.1000)'
    ])
  })

  it('restores through the atomic RPC and audits the restore', async () => {
    const notify = vi.fn()

    const restored = await restoreRecycleItem({ item: customerItem, t, notify })

    expect(restored).toBe(true)
    expect(h.operations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          table: 'rpc',
          op: 'finance_recycle_bin_restore',
          params: { p_item_id: customerItem.id }
        })
      ])
    )
    expect(writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'recycle_bin.restored',
        entityId: customerItem.id,
        details: expect.objectContaining({ sourceEntityType: 'customer' })
      })
    )
    expect(notify).toHaveBeenCalledWith(
      expect.stringContaining('recycleBinRestoredSuccessfully'),
      'success'
    )
  })

  it('does not audit a failed restore', async () => {
    h.rpcError = { message: 'permission denied' }
    const notify = vi.fn()

    const restored = await restoreRecycleItem({ item: customerItem, t, notify })

    expect(restored).toBe(false)
    expect(writeAuditLog).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledWith(
      expect.stringContaining('recycleBinRestoreFailed'),
      'error'
    )
  })

  it('does not audit a restore when the snapshot was already handled', async () => {
    h.rpcResult = { ok: false, reason: 'snapshot_not_found' }
    const notify = vi.fn()

    const restored = await restoreRecycleItem({ item: customerItem, t, notify })

    expect(restored).toBe(false)
    expect(writeAuditLog).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledWith(
      expect.stringContaining('recycleBinRestoreFailed'),
      'error'
    )
  })

  it('purges a saved item and audits it', async () => {
    const notify = vi.fn()

    const purged = await purgeRecycleItem({ item: customerItem, t, notify })

    expect(purged).toBe(true)
    expect(h.operations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ table: 'recycle_bin', op: 'delete' })
      ])
    )
    expect(writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'recycle_bin.purged' })
    )
    expect(notify).toHaveBeenCalledWith(
      expect.stringContaining('recycleBinPurgedSuccessfully'),
      'success'
    )
  })

  it('does not audit a failed purge', async () => {
    h.purgeError = { message: 'permission denied' }
    const notify = vi.fn()

    const purged = await purgeRecycleItem({ item: customerItem, t, notify })

    expect(purged).toBe(false)
    expect(writeAuditLog).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledWith(
      expect.stringContaining('recycleBinPurgeFailed'),
      'error'
    )
  })

  it('does not audit a purge when no row was removed', async () => {
    h.deleteMissing = true
    const notify = vi.fn()

    const purged = await purgeRecycleItem({ item: customerItem, t, notify })

    expect(purged).toBe(false)
    expect(writeAuditLog).not.toHaveBeenCalled()
  })
})

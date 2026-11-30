import { describe, expect, it, vi } from 'vitest'
import {
  calculateSettlementTotals,
  loadAgentSettlementTotals,
  saveAgentSettlement
} from './agentSettlementMath'

function createQuery(result) {
  const query = {
    select: vi.fn(() => query),
    eq: vi.fn(() => query),
    in: vi.fn(() => query),
    insert: vi.fn(() => query),
    then: (resolve, reject) =>
      Promise.resolve(result).then(resolve, reject)
  }

  return query
}

const rpcMissing = { code: 'PGRST202', message: 'function not found' }

describe('agent settlement math', () => {
  it('uses the server totals RPC when it is available', async () => {
    const client = {
      rpc: vi.fn(async () => ({
        data: {
          assigned_amount: 90000,
          total_collected: 12000,
          previously_settled: 5000,
          available_for_settlement: 7000
        },
        error: null
      })),
      from: vi.fn()
    }

    const totals = await loadAgentSettlementTotals(7, client)

    expect(client.rpc).toHaveBeenCalledWith(
      'finance_agent_settlement_totals',
      { p_agent_id: 7 }
    )
    expect(client.from).not.toHaveBeenCalled()
    expect(totals).toEqual({
      assignedAmount: 90000,
      totalCollected: 12000,
      previouslySettled: 5000,
      availableForSettlement: 7000,
      source: 'rpc'
    })
  })

  it('falls back to ledger reads when the RPC is not deployed', async () => {
    const queries = {
      category_agent_assignments: createQuery({
        data: [
          { category_id: 3, collection_type: 'daily' }
        ],
        error: null
      }),
      agent_settlements: createQuery({
        data: [
          {
            agent_id: 7,
            total_collected: 5000,
            status: 'settled'
          },
          {
            agent_id: 7,
            total_collected: 900,
            status: 'pending'
          }
        ],
        error: null
      }),
      finance_records: createQuery({
        data: [
          {
            id: 11,
            amount: 50000,
            finance_type: 'daily',
            collection_category_id: 3
          },
          {
            id: 12,
            amount: 40000,
            finance_type: 'weekly',
            collection_category_id: 3
          }
        ],
        error: null
      }),
      finance_payments: createQuery({
        data: [
          { finance_record_id: 11, payment_amount: 8000 },
          { finance_record_id: 12, payment_amount: 9000 },
          { finance_record_id: 99, payment_amount: 1000 }
        ],
        error: null
      })
    }

    const client = {
      rpc: vi.fn(async () => ({ data: null, error: rpcMissing })),
      from: vi.fn((table) => queries[table])
    }

    const totals = await loadAgentSettlementTotals(7, client)

    expect(totals).toEqual({
      assignedAmount: 50000,
      totalCollected: 8000,
      previouslySettled: 5000,
      availableForSettlement: 3000,
      source: 'client'
    })
    expect(queries.finance_records.in).toHaveBeenCalledWith(
      'collection_category_id',
      [3]
    )
  })

  it('calculates settled and partial totals from supplied rows', () => {
    const totals = calculateSettlementTotals({
      agentId: 7,
      assignments: [
        { category_id: 3, collection_type: 'all' }
      ],
      financeRecords: [
        {
          id: 11,
          amount: 10000,
          finance_type: 'daily',
          collection_category_id: 3
        }
      ],
      payments: [
        { finance_record_id: 11, payment_amount: 2500 }
      ],
      settlements: [
        { agent_id: 7, total_collected: 1000, status: 'partial' }
      ]
    })

    expect(totals).toEqual({
      assignedAmount: 10000,
      totalCollected: 2500,
      previouslySettled: 1000,
      availableForSettlement: 1500
    })
  })

  it('saves through the server RPC with server-computed fields', async () => {
    const client = {
      rpc: vi.fn(async () => ({
        data: { id: 42, status: 'settled' },
        error: null
      })),
      from: vi.fn()
    }

    const result = await saveAgentSettlement({
      agentId: 7,
      settlementDate: '2026-11-30',
      remittedAmount: 7000,
      returnedAmount: 0,
      notes: '  complete  ',
      assignedAmount: 90000,
      availableForSettlement: 7000,
      userId: 'user-1',
      client
    })

    expect(client.rpc).toHaveBeenCalledWith(
      'finance_create_agent_settlement',
      {
        p_agent_id: 7,
        p_settlement_date: '2026-11-30',
        p_remitted_amount: 7000,
        p_returned_amount: 0,
        p_notes: 'complete'
      }
    )
    expect(client.from).not.toHaveBeenCalled()
    expect(result.source).toBe('rpc')
  })

  it('keeps the direct insert compatibility path', async () => {
    const insertQuery = createQuery({ data: [{ id: 43 }], error: null })
    const client = {
      rpc: vi.fn(async () => ({ data: null, error: rpcMissing })),
      from: vi.fn(() => insertQuery)
    }

    const result = await saveAgentSettlement({
      agentId: 7,
      settlementDate: '2026-11-30',
      remittedAmount: 3000,
      returnedAmount: 1000,
      notes: '',
      assignedAmount: 90000,
      availableForSettlement: 7000,
      userId: 'user-1',
      client
    })

    expect(client.from).toHaveBeenCalledWith('agent_settlements')
    expect(insertQuery.insert).toHaveBeenCalledWith({
      agent_id: 7,
      settlement_date: '2026-11-30',
      assigned_amount: 90000,
      total_collected: 4000,
      remitted_amount: 3000,
      returned_amount: 1000,
      variance: 3000,
      status: 'partial',
      notes: null,
      created_by: 'user-1'
    })
    expect(result.source).toBe('client')
  })
})

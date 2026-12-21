import { beforeEach, describe, expect, it, vi } from 'vitest'

const query = {
  select: vi.fn(() => query),
  eq: vi.fn(() => query),
  order: vi.fn(() => query),
  limit: vi.fn(),
  maybeSingle: vi.fn()
}

vi.mock('./supabase', () => ({
  supabase: {
    from: vi.fn(() => query)
  }
}))

import { supabase } from './supabase'
import { getAgentRecord, listAssignedRecoveryCases } from './agentAutoFinance'

describe('agent Auto Finance service', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    query.select.mockReturnValue(query)
    query.eq.mockReturnValue(query)
    query.order.mockReturnValue(query)
  })

  it('scopes recovery cases to the signed-in agent only', async () => {
    const rows = [{ id: 7, status: 'open', assigned_agent_id: 42 }]
    query.limit.mockResolvedValueOnce({ data: rows, error: null })

    const result = await listAssignedRecoveryCases({ agentId: 42 })

    expect(supabase.from).toHaveBeenCalledWith('auto_recovery_cases')
    expect(query.eq).toHaveBeenCalledWith('assigned_agent_id', 42)
    expect(query.order).toHaveBeenCalledWith('opened_at', { ascending: false })
    expect(query.limit).toHaveBeenCalledWith(200)
    expect(result).toEqual({ data: rows, error: null })
  })

  it('does not query when no agent id is available', async () => {
    const result = await listAssignedRecoveryCases({ agentId: null })

    expect(supabase.from).not.toHaveBeenCalled()
    expect(result).toEqual({ data: [], error: null })
  })

  it('loads the agent row by auth user id', async () => {
    const agent = { id: 42, agent_id: 'AG-42', full_name: 'Test Agent' }
    query.maybeSingle.mockResolvedValueOnce({ data: agent, error: null })

    const result = await getAgentRecord('user-1')

    expect(supabase.from).toHaveBeenCalledWith('agents')
    expect(query.eq).toHaveBeenCalledWith('auth_user_id', 'user-1')
    expect(result.data).toEqual(agent)
  })
})

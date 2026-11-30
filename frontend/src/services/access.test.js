import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  profile: null,
  profileError: null,
  serverRole: 'client',
  rpcError: null
}))

vi.mock('./supabase', () => ({
  supabase: {
    from: (table) => {
      if (table !== 'profiles') throw new Error(`Unexpected table: ${table}`)
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: () => Promise.resolve({ data: h.profile, error: h.profileError })
          })
        })
      }
    },
    rpc: (name) => {
      if (name !== 'current_user_role') throw new Error(`Unexpected rpc: ${name}`)
      return Promise.resolve({ data: h.serverRole, error: h.rpcError })
    }
  }
}))

let resolveAccessForUser

beforeEach(async () => {
  vi.resetModules()
  h.profile = { id: 'user-1', full_name: 'Test User', role: 'agent' }
  h.profileError = null
  h.serverRole = 'client'
  h.rpcError = null
  ;({ resolveAccessForUser } = await import('./access'))
})

describe('resolveAccessForUser', () => {
  it('denies a stale agent profile when the server reports client', async () => {
    const { access } = await resolveAccessForUser({
      id: 'user-1',
      email: 'stale@example.com'
    })

    expect(access.role).toBe(null)
    expect(access.source).toBe('server')
    expect(access.serverRole).toBe('client')
  })

  it('honours the server admin role over a stale profile role', async () => {
    h.serverRole = 'admin'

    const { access } = await resolveAccessForUser({
      id: 'user-1',
      email: 'owner@example.com'
    })

    expect(access.role).toBe('admin')
    expect(access.source).toBe('server')
  })

  it('falls back to the profile role when the RPC is unavailable', async () => {
    h.rpcError = {
      code: 'PGRST202',
      message: 'Could not find the function public.current_user_role'
    }

    const { access } = await resolveAccessForUser({
      id: 'user-1',
      email: 'agent.one@example.com'
    })

    expect(access.role).toBe('agent')
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import { apiBase, isApiConfigured } from './apiBase'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('apiBase', () => {
  it('keeps Supabase-only mode when VITE_API_URL is empty', () => {
    vi.stubEnv('VITE_API_URL', '')
    expect(apiBase()).toBe('')
    expect(isApiConfigured()).toBe(false)
  })

  it('resolves same-origin mode to a relative base', () => {
    vi.stubEnv('VITE_API_URL', 'same-origin')
    expect(apiBase()).toBe('')
    expect(isApiConfigured()).toBe(true)
  })

  it('resolves / to a relative base', () => {
    vi.stubEnv('VITE_API_URL', '/')
    expect(apiBase()).toBe('')
    expect(isApiConfigured()).toBe(true)
  })

  it('normalizes an external API origin', () => {
    vi.stubEnv('VITE_API_URL', 'http://localhost:4000/')
    expect(apiBase()).toBe('http://localhost:4000')
    expect(isApiConfigured()).toBe(true)
  })
})

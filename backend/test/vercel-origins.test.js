import assert from 'node:assert/strict'
import test from 'node:test'

process.env.NODE_ENV = 'test'
process.env.SUPABASE_URL = 'https://example.supabase.co'
process.env.SUPABASE_ANON_KEY = 'test-anon-key'
process.env.VERCEL_URL = 'finance-git-main.vercel.app'
process.env.VERCEL_BRANCH_URL = 'https://finance-preview.vercel.app'

const { config } = await import('../src/config.js')

test('allows Vercel deployment and branch origins in addition to configured origins', () => {
  assert.ok(config.corsOrigins.includes('https://finance-git-main.vercel.app'))
  assert.ok(config.corsOrigins.includes('https://finance-preview.vercel.app'))
  assert.ok(config.corsOrigins.includes('http://localhost:8080'))
})

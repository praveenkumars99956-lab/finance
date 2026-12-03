import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'

const USER_ID = '11111111-1111-1111-1111-111111111111'
const AGENT_ID = '22222222-2222-2222-2222-222222222222'
const CATEGORY_ID = '33333333-3333-3333-3333-333333333333'
const FINANCE_ID = '9001'

const envText = readFileSync('.env', 'utf8')
const supabaseUrl = envText
  .match(/^VITE_SUPABASE_URL\s*=\s*(.*)$/m)?.[1]
  ?.trim()
  .replace(/^(['"])(.*)\1$/, '$2')
const storageKey = `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`

const jsonHeaders = {
  'content-type': 'application/json',
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,PATCH,DELETE,OPTIONS'
}

const user = {
  id: USER_ID,
  aud: 'authenticated',
  role: 'authenticated',
  email: 'agent@example.test',
  app_metadata: { provider: 'email', providers: ['email'] },
  user_metadata: {},
  created_at: '2024-01-01T00:00:00Z'
}

const session = {
  access_token: 'stub-access-token',
  refresh_token: 'stub-refresh-token',
  token_type: 'bearer',
  expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  user
}

async function stubSupabase(page) {
  await page.route('**/auth/v1/**', async (route) => {
    const url = route.request().url()
    if (route.request().method() === 'OPTIONS') {
      return route.fulfill({ status: 200, headers: jsonHeaders, body: '' })
    }
    if (url.includes('/user')) {
      return route.fulfill({
        status: 200,
        headers: jsonHeaders,
        body: JSON.stringify(user)
      })
    }
    return route.fulfill({
      status: 200,
      headers: jsonHeaders,
      body: JSON.stringify(session)
    })
  })

  await page.route('**/rest/v1/**', async (route) => {
    const url = route.request().url()
    if (route.request().method() === 'OPTIONS') {
      return route.fulfill({ status: 200, headers: jsonHeaders, body: '' })
    }

    let body = []
    if (url.includes('/rpc/current_user_role')) {
      body = 'agent'
    } else if (url.includes('/rpc/finance_current_workspace_id')) {
      body = 'stub-workspace'
    } else if (url.includes('/profiles')) {
      body = [{ id: USER_ID, full_name: 'Stub Agent', role: 'agent' }]
    } else if (url.includes('/agents')) {
      body = [
        {
          id: AGENT_ID,
          agent_id: 'AGSTUB1',
          full_name: 'Stub Agent',
          status: 'active',
          auth_user_id: USER_ID
        }
      ]
    } else if (url.includes('/category_agent_assignments')) {
      body = [
        {
          id: '44444444-4444-4444-4444-444444444444',
          agent_id: AGENT_ID,
          category_id: CATEGORY_ID,
          collection_type: 'daily',
          status: 'active'
        }
      ]
    } else if (url.includes('/finance_records')) {
      body = [
        {
          id: FINANCE_ID,
          finance_type: 'daily',
          principal_amount: 10000,
          pending: 5000,
          entry_date: '2026-11-01',
          status: 'partiallyPaid',
          loan_status: 'active',
          collection_category_id: CATEGORY_ID,
          customer_id: '55555555-5555-5555-5555-555555555555',
          customers: {
            id: '55555555-5555-5555-5555-555555555555',
            customer_id: 'CUSTSTUB1',
            full_name: 'Stub Customer',
            phone: '9876543210',
            address: 'Stub address',
            status: 'active'
          },
          collection_categories: {
            id: CATEGORY_ID,
            category_name: 'Stub Category'
          }
        }
      ]
    }

    const accept = route.request().headers()['accept'] || ''
    const wantsSingle = accept.includes('vnd.pgrst.object+json')
    const result = wantsSingle && Array.isArray(body) ? body[0] ?? null : body

    return route.fulfill({
      status: 200,
      headers: jsonHeaders,
      body: JSON.stringify(result)
    })
  })
}

test('record collection form fits a phone screen', async ({
  page
}, testInfo) => {
  test.skip(
    testInfo.project.name !== 'mobile',
    'Phone-width alignment is only exercised in the mobile project.'
  )

  await stubSupabase(page)
  await page.addInitScript(
    ({ key, next }) => {
      window.localStorage.setItem(key, JSON.stringify(next))
      window.localStorage.setItem(`${key}-user`, JSON.stringify(next.user))
    },
    { key: storageKey, next: session }
  )

  await page.goto(`/agent/collection/${FINANCE_ID}`)
  await expect(page.locator('form')).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(500)

  const geometry = await page.evaluate(() => {
    const viewportWidth = document.documentElement.clientWidth
    const box = (element) => {
      if (!element) return null
      const rect = element.getBoundingClientRect()
      return {
        text: (element.textContent || '').trim().slice(0, 70),
        left: Math.round(rect.left),
        right: Math.round(rect.right),
        width: Math.round(rect.width)
      }
    }

    const calendar = document.querySelector('[role="group"]')

    return {
      viewportWidth,
      pageOverflow:
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
      calendar: box(calendar),
      amount: box(document.querySelector('.agent-collection-amount-input')),
      status: box(document.querySelector('.agent-collection-status-card')),
      gpsPresent: Boolean(document.querySelector('.agent-collection-gps-button')),
      proofPresent: Boolean(document.querySelector('.agent-collection-proof-input')),
      submit: box(document.querySelector('.agent-collection-submit')),
      dayButtons: calendar
        ? Array.from(calendar.querySelectorAll('button'))
            .filter((button) => /^(?:[1-9]|[12]\d|3[01])$/.test((button.textContent || '').trim()))
            .map(box)
        : []
    }
  })

  expect(geometry.pageOverflow).toBeLessThanOrEqual(1)
  expect(geometry.dayButtons).toHaveLength(31)

  expect(geometry.gpsPresent, 'GPS capture must not appear on collection').toBe(false)
  expect(geometry.proofPresent, 'photo upload must not appear on collection').toBe(false)

  for (const key of [
    'calendar',
    'amount',
    'status',
    'submit'
  ]) {
    expect(geometry[key], `${key} control is missing`).not.toBeNull()
    expect(geometry[key].left).toBeGreaterThanOrEqual(-1)
    expect(geometry[key].right).toBeLessThanOrEqual(
      geometry.viewportWidth + 1
    )
  }

  for (const [index, day] of geometry.dayButtons.entries()) {
    expect(day.right, `day ${index + 1} is outside the viewport`).toBeLessThanOrEqual(
      geometry.viewportWidth + 1
    )
  }
})

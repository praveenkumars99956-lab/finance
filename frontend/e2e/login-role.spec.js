import { expect, test } from '@playwright/test'

function agentCredentials() {
  const email = process.env.E2E_AGENT_EMAIL
  const password = process.env.E2E_AGENT_PASSWORD
  if (!email || !password) {
    test.skip(true, 'Agent credentials are required in frontend/.env.e2e.')
  }
  return { email, password }
}

async function submitLogin(page, role, credentials) {
  await page.goto('/')
  await page.getByRole('button', { name: new RegExp(`^${role}$`, 'i') }).click()
  await page.locator('#login-email').fill(credentials.email)
  await page.locator('#login-password').fill(credentials.password)
  await page.locator('.login-form button[type="submit"]').click()
}

async function stubServerRole(page, role, calls) {
  await page.route('**/rest/v1/rpc/current_user_role', async (route) => {
    calls.count += 1
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(role)
    })
  })
}

test('login rejects a stale agent profile when the server reports client', async ({
  page
}) => {
  const credentials = agentCredentials()
  const calls = { count: 0 }
  await stubServerRole(page, 'client', calls)

  await submitLogin(page, 'agent', credentials)

  // The authoritative server role wins over profiles.role = 'agent': the
  // account stays on the login form instead of entering an unusable portal.
  await expect(page).toHaveURL((url) => url.pathname === '/')
  await expect(page.locator('#login-email')).toHaveCount(1)
  await expect(page.locator('.login-form > div[style]')).toContainText(
    /does not match the selected/i
  )
  await expect(page.locator('#agent-sidebar')).toHaveCount(0)
  expect(calls.count, 'current_user_role should be consulted at login').toBeGreaterThan(0)
})

test('login honours a server admin role over a stale agent profile', async ({
  page
}) => {
  const credentials = agentCredentials()
  const calls = { count: 0 }
  await stubServerRole(page, 'admin', calls)

  await submitLogin(page, 'admin', credentials)

  await expect(page.locator('#login-email')).toHaveCount(0, {
    timeout: 45_000
  })
  await expect(page).toHaveURL((url) => url.pathname === '/admin')
  await expect(page.locator('#admin-sidebar')).toHaveCount(1)
  expect(calls.count, 'current_user_role should be consulted at login').toBeGreaterThan(0)
})

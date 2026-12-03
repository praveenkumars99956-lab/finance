import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'

const adminRoutes = [
  '/admin',
  '/loans',
  '/customers',
  '/collections',
  '/payments',
  '/pending',
  '/reports',
  '/reports/collections',
  '/audit-logs',
  '/recycle-bin',
  '/settings',
  '/categories',
  '/agents',
  '/assignments',
  '/settlements',
  '/daily',
  '/weekly',
  '/monthly',
  '/interest-only',
  '/daily/manage',
  '/weekly/manage',
  '/monthly/manage',
  '/interest-only/manage'
]

const publicRoutes = [
  '/',
  '/admin/create',
  '/forgot-password',
  '/reset-password'
]

const agentRoutes = [
  '/agent',
  '/agent/today',
  '/agent/pending',
  '/agent/customers',
  '/agent/history',
  '/agent/settlement',
  '/agent/profile',
  '/agent/loans/daily',
  '/agent/loans/weekly',
  '/agent/loans/monthly',
  '/agent/loans/interest_only'
]

function required(name) {
  const value = process.env[name]
  if (!value) {
    throw new Error(`Set ${name} in frontend/.env.e2e for this test.`)
  }
  return value
}

async function loginAs(page, role) {
  await page.goto('/')

  await page
    .getByRole('button', { name: new RegExp(`^${role}$`, 'i') })
    .click()

  const emailKey = role === 'admin' ? 'E2E_EMAIL' : 'E2E_AGENT_EMAIL'
  const passwordKey = role === 'admin' ? 'E2E_PASSWORD' : 'E2E_AGENT_PASSWORD'

  await page.locator('#login-email').fill(required(emailKey))
  await page.locator('#login-password').fill(required(passwordKey))
  await page.locator('form button[type="submit"]').click()

  await expect(page.locator('#login-email')).toHaveCount(0, {
    timeout: 45_000
  })
}

async function clearToasts(page) {
  const closes = page.locator('.toast-close')
  const count = await closes.count()
  for (let i = 0; i < count; i += 1) {
    await closes.first().click().catch(() => {})
  }
}

async function discoverCustomerId(page) {
  await page.goto('/customers')
  await page.waitForTimeout(2500)

  const viewButton = page.getByRole('button', { name: /view profile/i }).first()
  if ((await viewButton.count()) === 0) return null

  try {
    await Promise.all([
      page.waitForURL((url) => /^\/customers\/\d+$/.test(url.pathname), {
        timeout: 15_000
      }),
      viewButton.click()
    ])
  } catch {
    return null
  }

  const match = page.url().match(/\/customers\/(\d+)/)
  return match ? match[1] : null
}

async function collectPageAudit(page) {
  return page.evaluate(() => {
    const issues = []
    const summary = {
      tables: [],
      buttons: 0,
      controls: 0
    }

    const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim()

    const isVisible = (element) => {
      if (!element) return false
      const style = window.getComputedStyle(element)
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        Number(style.opacity) === 0
      ) {
        return false
      }
      const rect = element.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0
    }

    const badData = /(?:^|\b)(undefined|null|NaN|Invalid Date|Infinity|\[object Object\])(?:\b|$)/i

    const describe = (element) => {
      const text = clean(
        element.getAttribute?.('aria-label') ||
          element.getAttribute?.('title') ||
          element.innerText ||
          element.textContent ||
          ''
      )
      return text.slice(0, 80)
    }

    const hasScrollableAncestor = (element) => {
      let node = element.parentElement
      while (node && node !== document.body) {
        const style = window.getComputedStyle(node)
        if (
          /(auto|scroll)/.test(style.overflowX) &&
          node.scrollWidth > node.clientWidth
        ) {
          return true
        }
        node = node.parentElement
      }
      return false
    }

    const isHiddenByAncestor = (element) => {
      let node = element
      while (node && node !== document.body) {
        if (
          node.getAttribute?.('aria-hidden') === 'true' ||
          node.hasAttribute?.('inert')
        ) {
          return true
        }

        if (
          node.matches?.(
            'aside, nav, [class*="sidebar"], [class*="drawer"], [class*="menu"]'
          )
        ) {
          const rect = node.getBoundingClientRect()
          if (rect.right <= 1 || rect.left >= window.innerWidth - 1) {
            return true
          }
        }

        node = node.parentElement
      }
      return false
    }

    const tables = Array.from(document.querySelectorAll('table')).filter(isVisible)

    tables.forEach((table, tableIndex) => {
      const label = `table ${tableIndex + 1}`
      const headers = Array.from(table.querySelectorAll('thead th'))
        .filter(isVisible)
        .map((header) => clean(header.innerText))
      const rows = Array.from(table.querySelectorAll('tbody tr')).filter(isVisible)

      summary.tables.push({
        headers: headers.slice(0, 30),
        rows: rows.length
      })

      if (headers.length === 0 && rows.length > 0) {
        issues.push(`${label}: has data rows but no column headers`)
      }

      headers.forEach((header, headerIndex) => {
        if (!header) {
          issues.push(`${label} column ${headerIndex + 1}: empty header`)
        }
      })

      if (new Set(headers).size !== headers.length) {
        issues.push(`${label}: duplicate column headers`)
      }

      rows.forEach((row, rowIndex) => {
        const cells = Array.from(row.querySelectorAll('td'))
        const columnCount = cells.reduce(
          (total, cell) => total + (Number(cell.getAttribute('colspan')) || 1),
          0
        )

        if (headers.length > 0 && columnCount !== headers.length) {
          issues.push(
            `${label} row ${rowIndex + 1}: ${columnCount} cells vs ${headers.length} headers`
          )
        }

        cells.forEach((cell, cellIndex) => {
          const text = clean(cell.innerText)
          if (badData.test(text)) {
            issues.push(
              `${label} row ${rowIndex + 1} column ${cellIndex + 1}: bad data "${text.slice(
                0,
                80
              )}"`
            )
          }
        })
      })
    })

    const viewportWidth = document.documentElement.clientWidth
    const buttons = Array.from(document.querySelectorAll('button')).filter(
      (button) => isVisible(button) && !isHiddenByAncestor(button)
    )

    summary.buttons = buttons.length

    buttons.forEach((button, buttonIndex) => {
      const name = describe(button)
      if (!name) {
        issues.push(
          `button ${buttonIndex + 1} (${button.className || 'no class'}): missing accessible name`
        )
      }

      const rect = button.getBoundingClientRect()
      if (rect.width < 2 || rect.height < 2) {
        issues.push(`button "${name || buttonIndex + 1}": zero-sized`)
      }

      if (
        !button.closest('.toast-container') &&
        (rect.left < -2 || rect.right > viewportWidth + 2) &&
        !hasScrollableAncestor(button)
      ) {
        issues.push(
          `button "${name || buttonIndex + 1}": outside horizontal viewport (${Math.round(
            rect.left
          )}..${Math.round(rect.right)} / ${viewportWidth})`
        )
      }
    })

    const controls = Array.from(
      document.querySelectorAll('input:not([type="hidden"]), select, textarea')
    ).filter((control) => isVisible(control) && !isHiddenByAncestor(control))

    summary.controls = controls.length

    controls.forEach((control, controlIndex) => {
      const id = control.id
      const label = id
        ? Array.from(document.querySelectorAll('label')).find(
            (candidate) => candidate.getAttribute('for') === id
          )
        : null
      const wrapped = control.closest('label')
      const aria =
        control.getAttribute('aria-label') ||
        control.getAttribute('aria-labelledby')
      const placeholder = control.getAttribute('placeholder')

      if (!label && !wrapped && !aria && !placeholder) {
        issues.push(
          `control ${controlIndex + 1} (${control.tagName.toLowerCase()}${
            id ? `#${id}` : ''
          }): no label, aria-label, or placeholder`
        )
      }

      const badValue = clean(control.value)
      if (badData.test(badValue)) {
        issues.push(
          `control ${controlIndex + 1}${id ? `#${id}` : ''}: bad value "${badValue.slice(
            0,
            80
          )}"`
        )
      }
    })

    return { issues, summary }
  })
}

async function auditRoute(page, path, issues, pageErrors, consoleErrors) {
  await clearToasts(page)

  try {
    await page.goto(path, { waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(900)
    await page
      .locator('.route-loading')
      .waitFor({ state: 'detached', timeout: 15_000 })
      .catch(() => {})
    await page.waitForTimeout(600)
  } catch (error) {
    issues.push(`${path}: navigation failed: ${error.message}`)
    return
  }

  const bodyText = await page.locator('body').innerText().catch(() => '')
  const routeErrors = pageErrors.filter((entry) => entry.route === path)
  const routeConsoleErrors = consoleErrors.filter((entry) => entry.route === path)

  if (routeErrors.length > 0) {
    routeErrors.forEach((entry) => {
      issues.push(`${path}: page error: ${entry.message}`)
    })
  }

  if (routeConsoleErrors.length > 0) {
    routeConsoleErrors.forEach((entry) => {
      issues.push(`${path}: console error: ${entry.message.slice(0, 160)}`)
    })
  }

  if (await page.locator('.route-loading').count()) {
    issues.push(`${path}: stuck on auth check`)
  }

  if (
    /Unable to (load|save|check)|Something went wrong|Internal Server Error/i.test(
      bodyText
    )
  ) {
    issues.push(`${path}: load/save error shown`)
  }

  const errorToasts = await page.locator('.toast--error').allInnerTexts()
  errorToasts.forEach((text) => {
    issues.push(`${path}: error toast: ${cleanText(text)}`)
  })

  const overflow = await page.evaluate(() =>
    Math.max(
      0,
      document.documentElement.scrollWidth -
        document.documentElement.clientWidth
    )
  )

  if (overflow > 2) {
    issues.push(`${path}: horizontal page overflow ${overflow}px`)
  }

  const audit = await collectPageAudit(page)

  audit.issues.forEach((issue) => {
    issues.push(`${path}: ${issue}`)
  })

  return audit.summary
}

function cleanText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim()
}

function formatAuditFailure(issues, limit = 60) {
  const shown = issues.slice(0, limit)
  const remainder = issues.length - shown.length
  return [
    `${issues.length} UI audit issue(s):`,
    ...shown.map((issue) => `- ${issue}`),
    remainder > 0 ? `...and ${remainder} more` : ''
  ]
    .filter(Boolean)
    .join('\n')
}

function writeAuditReport(name, payload) {
  const directory = path.join(process.cwd(), 'test-results')
  fs.mkdirSync(directory, { recursive: true })
  fs.writeFileSync(
    path.join(
      directory,
      `ui-audit-${name}-${test.info().project.name}.json`
    ),
    JSON.stringify(payload, null, 2)
  )
}

test.describe('full system UI audit - public', () => {
  test('public routes - columns, rows, buttons, data', async ({ page }) => {
    test.setTimeout(120_000)

    const currentRoute = { path: '/' }
    const pageErrors = []
    const consoleErrors = []

    page.on('pageerror', (error) => {
      pageErrors.push({ route: currentRoute.path, message: error.message })
    })
    page.on('console', (message) => {
      if (message.type() === 'error') {
        consoleErrors.push({
          route: currentRoute.path,
          message: message.text()
        })
      }
    })

    const issues = []

    for (const route of publicRoutes) {
      currentRoute.path = route
      await auditRoute(page, route, issues, pageErrors, consoleErrors)
    }

    const report = { issues, pageErrors, consoleErrors }
    writeAuditReport('public', report)
    await test.info().attach('ui-audit-public.json', {
      body: JSON.stringify(report, null, 2),
      contentType: 'application/json'
    })

    expect(issues, formatAuditFailure(issues)).toEqual([])
  })
})

test.describe('full system UI audit - admin', () => {
  let context
  let page
  let customerId = null
  const pageErrors = []
  const consoleErrors = []
  const currentRoute = { path: '/admin' }

  test.beforeAll(async ({ browser }, testInfo) => {
    context = await browser.newContext({
      baseURL: testInfo.project.use.baseURL,
      viewport: testInfo.project.use.viewport,
      deviceScaleFactor: testInfo.project.use.deviceScaleFactor,
      isMobile: testInfo.project.use.isMobile,
      hasTouch: testInfo.project.use.hasTouch
    })
    page = await context.newPage()
    page.on('pageerror', (error) => {
      pageErrors.push({ route: currentRoute.path, message: error.message })
    })
    page.on('console', (message) => {
      if (message.type() === 'error') {
        consoleErrors.push({
          route: currentRoute.path,
          message: message.text()
        })
      }
    })

    await loginAs(page, 'admin')
    customerId = await discoverCustomerId(page)
  })

  test.afterAll(async () => {
    if (context) await context.close()
  })

  test('admin routes - columns, rows, buttons, data', async () => {
    test.setTimeout(300_000)

    const routes = [...adminRoutes]
    if (customerId) {
      routes.push(`/customers/${customerId}`)
      routes.push(`/customers/${customerId}/finance`)
    }

    const issues = []
    const summaries = {}

    for (const route of routes) {
      currentRoute.path = route
      const summary = await auditRoute(
        page,
        route,
        issues,
        pageErrors,
        consoleErrors
      )
      if (summary) summaries[route] = summary
    }

    const report = { issues, summaries, pageErrors, consoleErrors }
    writeAuditReport('admin', report)
    await test.info().attach('ui-audit-admin.json', {
      body: JSON.stringify(report, null, 2),
      contentType: 'application/json'
    })

    expect(issues, formatAuditFailure(issues)).toEqual([])
  })
})

test.describe('full system UI audit - agent', () => {
  let context
  let page
  const pageErrors = []
  const consoleErrors = []
  const currentRoute = { path: '/agent' }

  test.beforeAll(async ({ browser }, testInfo) => {
    context = await browser.newContext({
      baseURL: testInfo.project.use.baseURL,
      viewport: testInfo.project.use.viewport,
      deviceScaleFactor: testInfo.project.use.deviceScaleFactor,
      isMobile: testInfo.project.use.isMobile,
      hasTouch: testInfo.project.use.hasTouch
    })
    page = await context.newPage()
    page.on('pageerror', (error) => {
      pageErrors.push({ route: currentRoute.path, message: error.message })
    })
    page.on('console', (message) => {
      if (message.type() === 'error') {
        consoleErrors.push({
          route: currentRoute.path,
          message: message.text()
        })
      }
    })

    await loginAs(page, 'agent')
  })

  test.afterAll(async () => {
    if (context) await context.close()
  })

  test('agent routes - columns, rows, buttons, data', async () => {
    test.setTimeout(300_000)

    const issues = []
    const summaries = {}

    for (const route of agentRoutes) {
      currentRoute.path = route
      const summary = await auditRoute(
        page,
        route,
        issues,
        pageErrors,
        consoleErrors
      )
      if (summary) summaries[route] = summary
    }

    const report = { issues, summaries, pageErrors, consoleErrors }
    writeAuditReport('agent', report)
    await test.info().attach('ui-audit-agent.json', {
      body: JSON.stringify(report, null, 2),
      contentType: 'application/json'
    })

    expect(issues, formatAuditFailure(issues)).toEqual([])
  })
})

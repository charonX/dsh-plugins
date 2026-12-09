import { expect, test, type Page } from '@playwright/test'

function appEntryUrl(): string {
  return process.env.DSH_E2E_URL ?? '/'
}

async function dismissOpenDialogs(page: Page): Promise<boolean> {
  const dialog = page.locator('dialog[open], [role="dialog"]')
  if ((await dialog.count()) === 0) return false
  const confirmBtn = dialog.last().getByRole('button', { name: /^(Continue|继续|知道了|OK|Close|关闭)$/i })
  if ((await confirmBtn.count()) > 0) {
    await confirmBtn.click({ timeout: 5_000 }).catch(() => {})
    await expect(dialog).toHaveCount(0, { timeout: 10_000 }).catch(() => {})
    return true
  }
  return false
}

async function openSteward(page: Page): Promise<void> {
  await page.goto(appEntryUrl(), { waitUntil: 'domcontentloaded' })
  const navBtn = page.getByRole('button', { name: /管家|Steward/i }).first()
  await expect(navBtn).toBeVisible({ timeout: 30_000 })

  const dialog = page.locator('dialog[open], [role="dialog"]')
  await dialog.first().waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {})
  await dismissOpenDialogs(page)

  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (await dismissOpenDialogs(page)) continue
    const clicked = await navBtn.click({ timeout: 2_500 }).then(() => true, () => false)
    if (clicked) {
      const mounted = await page.locator('#dsh-steward-page')
        .waitFor({ state: 'visible', timeout: 2_500 })
        .then(() => true, () => false)
      if (mounted && (await dialog.count()) === 0) return
    }
    await page.waitForTimeout(200)
  }
  await expect(page.locator('#dsh-steward-page')).toBeVisible()
}

test('minimalist Steward single page renders cleanly with zero console errors and no legacy board UI', async ({ page }) => {
  const pageErrors: string[] = []
  const consoleErrors: string[] = []
  page.on('pageerror', err => pageErrors.push(err.message))
  page.on('console', msg => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })

  await openSteward(page)

  await expect(page.locator('#dsh-steward-main-card')).toBeVisible()
  await expect(page.locator('#dsh-steward-dispatches-card')).toBeVisible()
  await expect(page.locator('#dsh-steward-memory-card')).toBeVisible()
  await expect(page.locator('#dsh-steward-open-main')).toBeVisible()
  await expect(page.locator('#dsh-steward-pin-select')).toBeVisible()
  await expect(page.locator('#dsh-steward-pin-apply')).toBeDisabled()
  await expect(page.locator('#dsh-steward-pin-reload')).toBeEnabled()

  await expect(page.locator('#dsh-manager-tab-board')).toHaveCount(0)
  await expect(page.locator('#dsh-manager-tab-team')).toHaveCount(0)
  await expect(page.locator('#dsh-manager-tab-monitor')).toHaveCount(0)
  await expect(page.locator('#dsh-manager-tab-settings')).toHaveCount(0)

  const bodyText = await page.locator('#dsh-steward-page').innerText()
  expect(/[\u{1F300}-\u{1FAFF}]/u.test(bodyText)).toBe(false)

  await page.locator('#dsh-steward-open-main').click()
  await expect(page.locator('#dsh-steward-page')).toHaveCount(0, { timeout: 15_000 })

  expect(pageErrors).toEqual([])
  expect(consoleErrors).toEqual([])
  console.log(`PASS AC-7 minimal-ui-e2e consoleErrors=${consoleErrors.length}`)
})

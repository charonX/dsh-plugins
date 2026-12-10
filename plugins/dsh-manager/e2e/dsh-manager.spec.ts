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
  const navBtn = page.getByRole('button', { name: /^Bots$/i }).first()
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

  await expect(page.locator('#dsh-bots-sidebar')).toBeVisible()
  await expect(page.locator('#dsh-bot-detail')).toBeVisible()
  await expect(page.locator('[data-bot-id="default"]')).toBeVisible()
  await expect(page.locator('#dsh-steward-main-card')).toBeVisible()
  await expect(page.locator('#dsh-bot-im-card')).toBeVisible()
  await expect(page.locator('#dsh-bot-config-card')).toBeVisible()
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

  // Create a secondary Bot through real web backend, verify persistence across reload, then clean up
  await page.locator('#dsh-bot-create-toggle').click()
  await expect(page.locator('#dsh-bot-create-card')).toBeVisible()
  await page.locator('#dsh-bot-create-name').fill('QA E2E Bot')
  await page.locator('#dsh-bot-create-persona').fill('Handle E2E verification tasks.')
  await page.locator('#dsh-bot-create-submit').click()

  const createdItem = page.locator('#dsh-bots-sidebar [data-bot-id]:not([data-bot-id="default"])').last()
  await expect(createdItem).toBeVisible({ timeout: 15_000 })
  await expect(createdItem).toContainText('QA E2E Bot')
  const createdBotId = await createdItem.getAttribute('data-bot-id')
  expect(createdBotId).toBeTruthy()

  await openSteward(page)
  const persistedItem = page.locator(`[data-bot-id="${String(createdBotId)}"]`)
  await expect(persistedItem).toBeVisible({ timeout: 15_000 })
  await persistedItem.click()
  await expect(page.locator('#dsh-bot-config-persona')).toHaveValue('Handle E2E verification tasks.')

  // Update config, toggle enable/disable, and verify persistence
  await page.locator('#dsh-bot-config-persona').fill('Updated E2E persona prompt.')
  await page.locator('#dsh-bot-config-save').click()
  await expect(page.locator('#dsh-bot-config-persona')).toHaveValue('Updated E2E persona prompt.')
  await page.locator('#dsh-bot-toggle-enabled').click()
  await expect(page.locator('#dsh-steward-open-main')).toBeDisabled()
  await page.locator('#dsh-bot-toggle-enabled').click()
  await expect(page.locator('#dsh-steward-open-main')).toBeEnabled()

  // Delete temporary QA Bot cleanly (2-step confirm) and return to default bot
  await page.locator('#dsh-bot-delete').click()
  await page.locator('#dsh-bot-delete').click()
  await expect(page.locator(`[data-bot-id="${String(createdBotId)}"]`)).toHaveCount(0, { timeout: 15_000 })

  const bodyText = await page.locator('#dsh-steward-page').innerText()
  expect(bodyText).not.toContain('管家')
  expect(/[\u{1F300}-\u{1FAFF}]/u.test(bodyText)).toBe(false)

  await page.locator('#dsh-steward-open-main').click()
  await expect(page.locator('#dsh-steward-page')).toHaveCount(0, { timeout: 15_000 })

  expect(pageErrors).toEqual([])
  expect(consoleErrors).toEqual([])
  console.log(`PASS AC-5 bots-workbench-e2e consoleErrors=${consoleErrors.length}`)
})

import type { Page } from '@playwright/test'
import { expect, test } from './support/fixtures'
import { createFirstGroup, signUp, tab } from './support/members'

const ASK_BODY =
  'Want a ping for your reminders, votes and results? Misses never get pushed to anyone.'
const OFF_HINT =
  "Notifications are off. No nudges, no 'you've been overtaken'. Everything still shows up here, you just have to look."

async function openSettings(page: Page) {
  await tab(page, 'Me').click()
  await page.getByRole('link', { name: 'Settings' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
}

/**
 * Playwright's headless Chromium reports every notification permission as "denied" and cannot
 * prompt, so the page's `Notification` permission is played from a device key instead:
 * `e2e.notifications` = default (unset) | denied; `requestPermission()` answers `denied` and stores
 * it, like a member tapping Block at the OS prompt.
 */
async function playNotificationPermission(page: Page) {
  await page.addInitScript(() => {
    const key = 'e2e.notifications'
    Object.defineProperty(Notification, 'permission', {
      configurable: true,
      get: () => (localStorage.getItem(key) === 'denied' ? 'denied' : 'default'),
    })
    Notification.requestPermission = async () => {
      localStorage.setItem(key, 'denied')
      return 'denied'
    }
  })
}

function offHint(page: Page) {
  return page.locator('[data-component="hint"]').filter({ hasText: OFF_HINT })
}

/**
 * Story 6.1 against the local stack (the build carries a public test VAPID key; service workers are
 * blocked in e2e, so nothing subscribes). Nothing asks on launch. Me > Settings shows this device's
 * push as Off; the row opens the pre-permission Sticky and "Not now" closes it without an OS
 * prompt. Today then shows the push-off Hint, whose "Not now" hides it for the week. Asked again
 * from Settings, "Turn on" reaches the OS prompt, which blocks: the row reads Blocked, and on
 * Today (Hint back after its week) "Turn on" opens the steps for allowing them in system settings.
 */
test('push permission: ask in context, decline, Hint on Today, blocked steps', async ({ page }) => {
  await playNotificationPermission(page)
  await signUp(page, { name: 'Ada' })
  await createFirstGroup(page, 'Ping Crew')

  // Nothing asks on launch or sign-in.
  await expect(page.locator('[data-component="push-ask"]')).toHaveCount(0)
  await expect(offHint(page)).toHaveCount(0)

  await openSettings(page)
  await page.getByRole('button', { name: 'Push on this device, Off' }).click()
  const ask = page.getByRole('region', { name: 'NOTIFICATIONS', exact: true })
  await expect(ask).toBeVisible()
  await expect(ask.getByText(ASK_BODY)).toBeVisible()
  await ask.getByRole('button', { name: 'Not now' }).click()
  await expect(ask).toBeHidden()
  await expect(page.getByRole('button', { name: 'Push on this device, Off' })).toBeVisible()

  await tab(page, 'Today').click()
  await expect(offHint(page)).toBeVisible()
  await offHint(page).getByRole('button', { name: 'Not now' }).click()
  await expect(offHint(page)).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible()
  await expect(offHint(page)).toHaveCount(0)

  // Asked again: "Turn on" reaches the OS prompt, which blocks.
  await openSettings(page)
  await page.getByRole('button', { name: 'Push on this device, Off' }).click()
  await ask.getByRole('button', { name: 'Turn on' }).click()
  await expect(ask).toBeHidden()
  await expect(page.getByRole('button', { name: 'Push on this device, Blocked' })).toBeVisible()

  // A week later the Hint is back (its dismissal dropped here).
  await page.evaluate(() => localStorage.removeItem('proofy.push.hintDismissedAt'))
  await page.reload()
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
  await tab(page, 'Today').click()
  await expect(offHint(page)).toBeVisible()
  await offHint(page).getByRole('button', { name: 'Turn on' }).click()
  const steps = page.getByRole('dialog', { name: 'Turn notifications back on' })
  await expect(steps).toBeVisible()
  await expect(steps.getByText('Tap Permissions, then Notifications.')).toBeVisible()
  await steps.getByRole('button', { name: 'Done' }).click()
  await expect(steps).toBeHidden()
})

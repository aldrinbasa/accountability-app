import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import { expect, test } from './support/fixtures'
import { createFirstGroup, signUp, tab } from './support/members'

const LABELS = [
  '19:00 nudge',
  'Votes to cast',
  'Vote results',
  'Someone passed you',
  'Weekly winner',
] as const

async function openSettings(page: Page) {
  await tab(page, 'Me').click()
  await page.getByRole('link', { name: 'Settings' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
}

/** Headless Chromium cannot prompt: the permission reads `default` (see push.spec.ts). */
async function playUndecidedPermission(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(Notification, 'permission', {
      configurable: true,
      get: () => 'default',
    })
  })
}

/** Flips a toggle and waits for `set_notification_pref` to answer. */
async function flip(page: Page, label: string, checked: boolean) {
  const row = page.getByRole('switch', { name: label, exact: true })
  const saved = page.waitForResponse(
    (response) => response.url().includes('/rpc/set_notification_pref') && response.ok(),
  )
  await row.click()
  await expect(row).toHaveAttribute('aria-checked', String(checked))
  await saved
}

/**
 * Story 6.8 against the local stack. A new member's five toggles are all on, with "My reminders"
 * after them and "Applies to all your groups.". "19:00 nudge" off survives a reload. "Weekly winner"
 * off then on while push is undecided shows the pre-permission Sticky after the save. psql then
 * queues a nudge for the member (nothing is written) and a vote result with "Vote results" off (the
 * row is written but never pushed; it shows in the bell).
 */
test('notification settings: toggles save, nudge off writes nothing, results still list', async ({
  page,
}) => {
  const dbUrl = process.env.DB_URL
  test.skip(!dbUrl, 'needs DB_URL (the local stack database; CI exports it)')

  await playUndecidedPermission(page)
  const email = await signUp(page, { name: 'Pia' })
  const groupId = await createFirstGroup(page, 'Prefs Crew')

  await openSettings(page)
  for (const label of LABELS) {
    await expect(page.getByRole('switch', { name: label, exact: true })).toHaveAttribute(
      'aria-checked',
      'true',
    )
  }
  await expect(page.getByRole('link', { name: 'My reminders' })).toBeVisible()
  await expect(page.getByText('Applies to all your groups.')).toBeVisible()

  // Turning one off asks nothing and is saved for the account.
  await flip(page, '19:00 nudge', false)
  const ask = page.getByRole('region', { name: 'NOTIFICATIONS', exact: true })
  await expect(ask).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('switch', { name: '19:00 nudge', exact: true })).toHaveAttribute(
    'aria-checked',
    'false',
  )

  // Off then on while push is undecided: the Sticky asks after the save.
  await flip(page, 'Weekly winner', false)
  await expect(ask).toHaveCount(0)
  await flip(page, 'Weekly winner', true)
  await expect(ask).toBeVisible()
  await ask.getByRole('button', { name: 'Not now' }).click()
  await expect(ask).toBeHidden()

  await flip(page, 'Vote results', false)

  const user = `(select id from auth.users where email = '${email}')`
  const params = (extra: string) => `jsonb_build_object('group_name', 'Prefs Crew', ${extra})`
  const out = execFileSync(
    'psql',
    [
      dbUrl as string,
      '-v',
      'ON_ERROR_STOP=1',
      '-t',
      '-A',
      '-c',
      `select private.queue_notification(${user}, '${groupId}', 'nudge', null, null, null, null, null,
         ${params("'activity_name', 'Study'")}, 'nudge:e2e:${randomUUID()}') is null;`,
      '-c',
      `select private.queue_notification(${user}, '${groupId}', 'vote_results', 'freeze',
         '${randomUUID()}', null, null, null,
         ${params("'activity_name', 'Study', 'outcome', 'approved'")}, null) is not null;`,
      '-c',
      `select count(*) filter (where type = 'nudge') || ','
           || bool_and(not push_wanted and push_status is null) filter (where type = 'vote_results')
         from public.notifications where user_id = ${user};`,
    ],
    { encoding: 'utf8', stdio: 'pipe' },
  )
  expect(out.trim().split(/\r?\n/)).toEqual(['t', 't', '0,true'])

  // The result is in the bell; the nudge is not.
  await page.reload()
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
  await tab(page, 'Today').click()
  const bell = page.getByRole('button', { name: /^Notifications/ })
  // The minute tick can add rows of its own: the count is not pinned.
  await expect(bell).toHaveAccessibleName(/^Notifications, \d+ unread$/)
  await bell.click()
  await expect(
    page.getByRole('button', { name: /^Your Study freeze was approved\./ }),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: /is still due today/ })).toHaveCount(0)
})

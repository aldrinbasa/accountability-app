import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { expect, test } from './support/fixtures'
import { createFirstGroup, signUp, tab } from './support/members'

/**
 * Story 6.2 against the local stack. No producer exists yet (Stories 6.4-6.7), so rows are queued
 * with psql through `private.queue_notification` (DB_URL, the local stack's database; CI exports
 * it). A fresh member's list is "All quiet."; two queued rows light the bell ("Notifications, 2
 * unread"); opening the list marks nothing read; tapping the nudge marks it read and opens Today;
 * tapping a vote whose challenge does not exist opens the Feed with "That's already wrapped up.".
 */
test('notifications: bell, list, tap to read and open, gone target', async ({ page }) => {
  const dbUrl = process.env.DB_URL
  test.skip(!dbUrl, 'needs DB_URL (the local stack database; CI exports it)')

  const email = await signUp(page, { name: 'Nia' })
  const groupId = await createFirstGroup(page, 'Bell Crew')

  const bell = page.getByRole('button', { name: /^Notifications/ })
  await expect(bell).toHaveAccessibleName('Notifications')
  await bell.click()
  await expect(page.getByRole('heading', { level: 1, name: 'Notifications' })).toBeVisible()
  await expect(page.getByText('All quiet.')).toBeVisible()
  await expect(page.getByText('Votes, results and nudges show up here too.')).toBeVisible()
  await page.getByRole('button', { name: 'Back' }).click()
  await expect(page.getByRole('heading', { level: 1, name: /^Today/ })).toBeVisible()

  const user = `(select id from auth.users where email = '${email}')`
  const params = (extra: string) => `jsonb_build_object('group_name', 'Bell Crew', ${extra})`
  execFileSync(
    'psql',
    [
      dbUrl as string,
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      `select private.queue_notification(${user}, '${groupId}', 'votes_to_cast', 'challenge',
         '${randomUUID()}', null, null, null,
         ${params("'challenger_name', 'Lena', 'owner_name', 'Dev', 'activity_name', 'Study'")}, null);`,
      '-c',
      `select private.queue_notification(${user}, '${groupId}', 'nudge', null, null, null, null, null,
         ${params("'activity_name', 'Study'")}, 'nudge:e2e:${randomUUID()}');`,
    ],
    { stdio: 'pipe' },
  )

  // The count refreshes when a tab opens, on app focus and on a push; a reload stands in for those.
  await page.reload()
  await expect(bell).toHaveAccessibleName('Notifications, 2 unread')
  await bell.click()
  const nudge = page.getByRole('button', { name: /^Study is still due today/ })
  const vote = page.getByRole('button', {
    name: /^Lena questioned Dev's Study\. Does this count\?/,
  })
  await expect(nudge).toContainText('Bell Crew')
  await expect(nudge).toContainText('unread')
  await expect(vote).toBeVisible()

  // Opening the list read nothing.
  await page.reload()
  await expect(nudge).toContainText('unread')

  await nudge.click()
  await expect(page.getByRole('heading', { level: 1, name: /^Today/ })).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`/today\\?g=${groupId}$`))
  await expect(bell).toHaveAccessibleName('Notifications, 1 unread')

  await bell.click()
  await expect(nudge).not.toContainText('unread')
  await vote.click()
  await expect(page.getByText("That's already wrapped up.")).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`/feed\\?g=${groupId}$`))
  await expect(page.getByRole('heading', { level: 1, name: /^Feed/ })).toBeVisible()
  await expect(bell).toHaveAccessibleName('Notifications')

  // Every tab carries the bell.
  await tab(page, 'Me').click()
  await expect(bell).toBeVisible()
})

import { expect, test } from './support/fixtures'
import { createFirstGroup, readInviteCode, signUp } from './support/members'
import { addTaskToday, checkIn } from './support/plan'

/**
 * Story 6.7 against the local stack, no psql: Ben plans two tasks due today and checks in one
 * (50, #1); Ada plans one and checks in (100), which passes Ben. `post_checkin` queues Ben's
 * `overtaken` row in the same transaction: his bell shows an unread "Ada just passed you on
 * Overtake Club." and the row opens the Board of that group.
 */
test('overtaken: a post that passes a friend fills their bell and opens the Board', async ({
  page,
  newPhone,
}) => {
  await signUp(page, { name: 'Ada' })
  const groupId = await createFirstGroup(page, 'Overtake Club')
  const code = await readInviteCode(page)

  const ben = await newPhone()
  await signUp(ben, { name: 'Ben', start: `/join/${code}` })
  await ben.getByRole('button', { name: 'Join', exact: true }).click()
  await expect(ben).toHaveURL(/\/today\?g=/)
  await addTaskToday(ben, 'Errand one')
  await addTaskToday(ben, 'Errand two')
  await checkIn(ben, 'Errand one')
  await expect(
    ben.getByRole('link', { name: '50 weekly points. Open the leaderboard' }),
  ).toBeVisible()
  await expect(ben.locator('[data-component="rank-chip"]')).toHaveText('#1')

  await page.reload()
  await addTaskToday(page, 'Grocery run')
  await checkIn(page, 'Grocery run')
  await expect(page.locator('[data-component="rank-chip"]')).toHaveText('#1 · passed Ben')

  await ben.goto(`/today?g=${groupId}`)
  const bell = ben.getByRole('button', { name: /^Notifications/ })
  // The minute tick may add Ben's 19:00 nudge for Errand two, so the count is not pinned.
  await expect(bell).toHaveAccessibleName(/^Notifications, \d+ unread$/)
  await bell.click()
  const row = ben.getByRole('button', { name: /^Ada just passed you on Overtake Club\./ })
  await expect(row).toBeVisible()
  await row.click()
  await expect(ben).toHaveURL(new RegExp(`/board\\?g=${groupId}$`))
})

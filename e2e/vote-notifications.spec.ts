import { execFileSync } from 'node:child_process'
import { expect, test } from './support/fixtures'
import { createFirstGroup, openGroupSettings, readInviteCode, signUp, tab } from './support/members'
import { addTaskToday, checkIn } from './support/plan'

/**
 * Story 6.6 against the local stack, in a group of three: the vote and result rows come from the
 * RPCs themselves (psql only holds the vote open). Ada posts her task; Ben questions it. Cy's bell
 * holds "Ben questioned Ada's Grocery run. Does this count?", which opens the Vote card. Cy votes
 * Counts; psql clears the early close that ballot set (so neither the minute tick nor the leave
 * settles the vote on it), then Cy leaves the group: the leave drops the ballot and the vote closes
 * with none left, so it didn't count. Ada's bell holds "Your Grocery run check-in didn't count. 1
 * said it doesn't count. Cy left before it closed.", which opens the Feed on the ruling sticky with
 * "Cy left before it closed.".
 */
test('vote and result notifications, with a voter who left before it closed', async ({
  page,
  newPhone,
}) => {
  const dbUrl = process.env.DB_URL
  test.skip(!dbUrl, 'needs DB_URL (the local stack database; CI exports it)')

  await signUp(page, { name: 'Ada' })
  const groupId = await createFirstGroup(page, 'Ping Crew')
  const code = await readInviteCode(page)

  const ben = await newPhone()
  await signUp(ben, { name: 'Ben', start: `/join/${code}` })
  await ben.getByRole('button', { name: 'Join', exact: true }).click()
  await expect(ben).toHaveURL(/\/today\?g=/)

  const cy = await newPhone()
  await signUp(cy, { name: 'Cy', start: `/join/${code}` })
  await cy.getByRole('button', { name: 'Join', exact: true }).click()
  await expect(cy).toHaveURL(/\/today\?g=/)

  await page.reload()
  await ben.reload()
  await addTaskToday(page, 'Grocery run')
  await checkIn(page, 'Grocery run')
  await expect(page.getByRole('button', { name: 'Check in Grocery run' })).toHaveCount(0)

  // Ben questions Ada's check-in.
  await tab(ben, 'Feed').click()
  const overflow = ben.getByRole('button', { name: "More actions for Ada's Grocery run check-in" })
  await expect(overflow).toBeVisible({ timeout: 15_000 })
  await overflow.click()
  await ben
    .getByRole('dialog', { name: "Ada's Grocery run check-in" })
    .getByRole('button', { name: 'Question it', exact: true })
    .click()
  const confirm = ben.getByRole('dialog', { name: "Question Ada's Grocery run?" })
  await confirm.getByRole('button', { name: 'Question it', exact: true }).click()
  await expect(confirm).toBeHidden()
  await expect(ben.locator('article[data-kind="vote"]')).toHaveCount(1)

  // Cy's bell: the vote row opens the Vote card. (The count refreshes when a tab opens, on app
  // focus and on a push; a reload stands in for those.)
  await cy.reload()
  const cyBell = cy.getByRole('button', { name: /^Notifications/ })
  await expect(cyBell).toHaveAccessibleName('Notifications, 1 unread', { timeout: 15_000 })
  await cyBell.click()
  const voteRow = cy.getByRole('button', {
    name: /^Ben questioned Ada's Grocery run\. Does this count\?/,
  })
  await expect(voteRow).toContainText('Ping Crew')
  await voteRow.click()
  await expect(cy).toHaveURL(new RegExp(`/feed/v/[0-9a-f-]+\\?g=${groupId}$`))
  const card = cy.locator('article[data-kind="vote"]')
  await expect(card.getByText("Ben questioned Ada's Grocery run check-in.")).toBeVisible({
    timeout: 15_000,
  })
  await expect(card).toBeFocused()

  await card.getByRole('button', { name: 'Vote: counts', exact: true }).click()
  await expect(
    cy.locator('[data-sonner-toast]').getByText('You said it counts', { exact: true }),
  ).toBeVisible()
  // Hold the vote open: the ballot set an early close 6 s out, which the minute tick would act on.
  // Fails loudly when the tick already closed it or no early close was set yet.
  execFileSync(
    'psql',
    [
      dbUrl as string,
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      `do $$ begin
         update public.challenges set early_close_at = null
         where group_id = '${groupId}' and status = 'open' and closed_at is null
           and early_close_at is not null;
         if not found then
           raise exception 'no open challenge with an early close: the minute tick closed it, or the ballot is missing';
         end if;
       end $$;`,
    ],
    { stdio: 'pipe' },
  )

  await cy.goto(`/today?g=${groupId}`)
  await openGroupSettings(cy, 'Ping Crew')
  await cy.getByRole('button', { name: 'Leave group' }).click()
  const leaveSheet = cy.getByRole('dialog', { name: 'Leave Ping Crew?' })
  await leaveSheet.getByRole('button', { name: 'Leave group' }).click()
  await expect(cy).toHaveURL(/\/today$/)

  // Ada's bell: the result row says who left, and opens the Feed on the ruling sticky.
  await page.reload()
  const adaBell = page.getByRole('button', { name: /^Notifications/ })
  await expect(adaBell).toHaveAccessibleName('Notifications, 1 unread', { timeout: 15_000 })
  await adaBell.click()
  const resultRow = page.getByRole('button', {
    name: /^Your Grocery run check-in didn't count\. 1 said it doesn't count\. Cy left before it closed\./,
  })
  await expect(resultRow).toContainText('Ping Crew')
  await resultRow.click()
  await expect(page).toHaveURL(new RegExp(`/feed/c/[0-9a-f-]+\\?g=${groupId}$`))
  const ruling = page.locator('article[data-kind="ruling"]')
  await expect(ruling.getByText('Cy left before it closed.', { exact: true })).toBeVisible({
    timeout: 15_000,
  })
  await expect(ruling).toBeFocused()
  await expect(page.getByText("That's already wrapped up.")).toHaveCount(0)
})

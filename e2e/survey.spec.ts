import { execFileSync } from 'node:child_process'
import type { Page } from '@playwright/test'
import { expect, test } from './support/fixtures'
import { createFirstGroup, signUp, tab } from './support/members'

/** Waits for the next `survey_status` answer (the Me screen asks it on every online visit). */
function surveyStatusAnswered(page: Page) {
  return page.waitForResponse(
    (response) => response.url().includes('/rest/v1/rpc/survey_status') && response.ok(),
  )
}

/**
 * Story 7.5 against the local stack. A new member is not asked; psql then moves their membership
 * 57 days back, so the next Me visit opens the one-time "Quick question" Sheet. Picking "More often"
 * closes it with "Thanks. Noted.", and a reload of Me (as on another device) never shows it again.
 */
test('8-week survey: due on Me once, answered, never shown again', async ({ page }) => {
  const dbUrl = process.env.DB_URL
  test.skip(!dbUrl, 'needs DB_URL (the local stack database; CI exports it)')

  const email = await signUp(page, { name: 'Sami' })
  await createFirstGroup(page, 'Survey Crew')
  const sheet = page.getByRole('dialog', { name: 'Quick question' })

  // A fresh member: Me asks, the survey is not due.
  let answered = surveyStatusAnswered(page)
  await tab(page, 'Me').click()
  await expect(page.getByRole('heading', { level: 1, name: 'Me' })).toBeVisible()
  await answered
  // Let the answer render before the negative check (it would pass at once otherwise).
  await page.waitForTimeout(500)
  await expect(sheet).toHaveCount(0)

  execFileSync(
    'psql',
    [
      dbUrl as string,
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      `update public.memberships set joined_at = now() - interval '57 days'
       where user_id = (select id from auth.users where email = '${email}');`,
    ],
    { stdio: 'pipe' },
  )

  await page.reload()
  await expect(sheet).toBeVisible()
  await expect(sheet.getByRole('heading', { name: 'Quick question' })).toBeFocused()
  const options = sheet.getByRole('group', {
    name: 'Since joining Proofy, do you do your thing more often than before?',
  })
  await expect(options.getByRole('button')).toHaveText([
    'More often',
    'About the same',
    'Less often',
  ])

  await options.getByRole('button', { name: 'More often' }).click()
  await expect(sheet).toBeHidden()
  await expect(page.getByText('Thanks. Noted.')).toBeVisible()
  await expect
    .poll(() => page.evaluate(() => (window.history.state as { sheet?: boolean } | null)?.sheet))
    .not.toBe(true)

  // Another visit (a reload, as on another device): the server says it is answered.
  answered = surveyStatusAnswered(page)
  await page.reload()
  await expect(page.getByRole('heading', { level: 1, name: 'Me' })).toBeVisible()
  await answered
  // Let the answer render before the negative check (it would pass at once otherwise).
  await page.waitForTimeout(500)
  await expect(sheet).toHaveCount(0)
})

import { execFileSync } from 'node:child_process'
import { expect, test } from './support/fixtures'
import { createFirstGroup, signUp, uniqueEmail } from './support/members'
import { addTaskToday, checkIn } from './support/plan'

/**
 * Story 7.3 against the local stack (captcha off there, as on any environment without its keys):
 * - Auth answering 429 to "Send code" shows "Too many tries. Wait a few minutes, then try again."
 *   under the email, which stays; once Auth answers again, the code is sent.
 * - A member who already has 30 check-ins today (seeded with psql, DB_URL) posts one more: the
 *   server's daily cap holds it, and Today shows "That's 30 check-ins today, the daily max. Your
 *   {title} photo will try again tomorrow." instead of the waiting Banner.
 */
test('Auth 429 on Send code shows the Field error and keeps the email', async ({ page }) => {
  const email = uniqueEmail()
  await page.route('**/auth/v1/otp*', (route) =>
    route.fulfill({
      status: 429,
      contentType: 'application/json',
      body: JSON.stringify({
        code: 429,
        error_code: 'over_email_send_rate_limit',
        msg: 'email rate limit exceeded',
      }),
    }),
  )
  await page.goto('/signin')
  await expect(page.getByRole('heading', { name: 'Sign in to Proofy' })).toBeVisible()
  const field = page.getByLabel('Email', { exact: true })
  await field.fill(email)
  await page.getByRole('button', { name: 'Send code' }).click()

  await expect(page.getByRole('alert')).toHaveText(
    'Too many tries. Wait a few minutes, then try again.',
  )
  await expect(field).toHaveValue(email)
  await expect(field).toBeFocused()
  await expect(page).toHaveURL(/\/signin$/)

  // Auth answers again: the same tap sends the code.
  await page.unroute('**/auth/v1/otp*')
  await page.getByRole('button', { name: 'Send code' }).click()
  await expect(page.getByRole('heading', { name: 'Check your email.' })).toBeVisible()
})

test('the 31st check-in of the day waits in the outbox with the daily-max Banner', async ({
  page,
}) => {
  const dbUrl = process.env.DB_URL
  test.skip(!dbUrl, 'needs DB_URL (the local stack database; CI exports it)')

  const email = await signUp(page, { name: 'Busy Bee' })
  const groupId = await createFirstGroup(page, 'Daily Max Crew')
  await addTaskToday(page, 'Inbox zero')

  // 30 check-ins already today (extras on the task, so its row is not done).
  execFileSync(
    'psql',
    [
      dbUrl as string,
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      `insert into public.checkins
         (id, group_id, user_id, commitment_id, session_id, captured_at, received_at, counted_at, is_late)
       select gen_random_uuid(), c.group_id, c.user_id, c.id, null, now(), now(), now(), false
       from public.commitments c
       join auth.users u on u.id = c.user_id
       cross join generate_series(1, 30)
       where c.group_id = '${groupId}' and c.name = 'Inbox zero' and u.email = '${email}';`,
    ],
    { stdio: 'pipe' },
  )

  await checkIn(page, 'Inbox zero')
  await expect(
    page.getByText(
      "That's 30 check-ins today, the daily max. Your Inbox zero photo will try again tomorrow.",
    ),
  ).toBeVisible()
  await expect(page.getByText(/photo waiting to send/)).toHaveCount(0)
  // Held, not posted: the row is still open for a check-in.
  await expect(page.getByRole('button', { name: 'Check in Inbox zero' })).toBeVisible()
})

import { execFileSync } from 'node:child_process'
import { expect, test } from './support/fixtures'
import { createFirstGroup, signUp, tab } from './support/members'

/**
 * Story 6.4 against the local stack. Headless Chromium reports notifications `denied`, so the
 * permission is played as undecided from an init script (as in push.spec.ts): the member's first
 * reminder ever shows the pre-permission Sticky inside the Plan sheet, "Not now" closes it, and the
 * task saves with its reminder. My plan shows the time; Me > Settings > My reminders lists it and its
 * row opens the task's edit sheet on Reminders. Then psql makes the reminder due (its time two
 * minutes ago, created and started earlier) and runs tick step 6, and the bell shows the reminder.
 */
test('reminders: add with the push ask, My plan, My reminders, tick step 6 fills the bell', async ({
  page,
}) => {
  const dbUrl = process.env.DB_URL
  test.skip(!dbUrl, 'needs DB_URL (the local stack database; CI exports it)')

  await page.addInitScript(() => {
    Object.defineProperty(Notification, 'permission', {
      configurable: true,
      get: () => 'default',
    })
  })
  const email = await signUp(page, { name: 'Rae' })
  const groupId = await createFirstGroup(page, 'Alarm Crew')

  // A task due today (habits start next week), with a 07:00 reminder.
  await page.getByRole('button', { name: 'Add a habit or task' }).click()
  const sheet = page.getByRole('dialog', { name: 'Add a habit or task' })
  await sheet.getByRole('radio', { name: 'Task' }).click()
  await sheet.getByRole('radio', { name: 'Groceries' }).first().click()
  await sheet.getByRole('textbox', { name: 'Name' }).fill('Grocery run')
  await sheet.getByRole('radio', { name: 'Today' }).click()
  const taskForm = sheet
    .locator('form')
    .filter({ has: page.getByRole('textbox', { name: 'Name' }) })
  await expect(taskForm.getByText(/^Fires daily until done or \w{3}$/)).toBeVisible()
  await taskForm.getByRole('button', { name: 'Add a reminder' }).click()
  await taskForm.getByLabel('Reminder 1').fill('07:00')
  const ask = sheet.getByRole('region', { name: 'NOTIFICATIONS', exact: true })
  await expect(ask).toBeVisible()
  await ask.getByRole('button', { name: 'Not now' }).click()
  await expect(ask).toBeHidden()
  await expect(taskForm.getByRole('button', { name: 'Remove reminder 07:00' })).toBeVisible()
  await taskForm.getByRole('button', { name: 'Save' }).click()
  await expect(sheet).toBeHidden()

  // My plan shows the time on the task's row.
  await tab(page, 'Me').click()
  await page.getByRole('link', { name: 'My plan' }).click()
  const row = page.locator('[data-component="plan-row"]', {
    has: page.getByRole('heading', { level: 3, name: 'Grocery run' }),
  })
  await expect(row.locator('[data-reminder-times]')).toHaveText('Reminders 07:00')

  // Me > Settings > My reminders; the row opens the task's edit sheet on Reminders.
  await page.getByRole('button', { name: 'Back' }).click()
  await page.getByRole('link', { name: 'Settings' }).click()
  await page.getByRole('link', { name: 'My reminders' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'My reminders' })).toBeVisible()
  const group = page.getByRole('region', { name: 'Alarm Crew' })
  await group.getByRole('link', { name: 'Grocery run · 07:00' }).click()
  const edit = page.getByRole('dialog', { name: 'Edit task' })
  await expect(edit.getByLabel('Reminder 1')).toHaveValue('07:00')
  await expect(edit.getByLabel('Reminder 1')).toBeFocused()
  await edit.getByRole('button', { name: 'Close' }).click()
  await expect(edit).toBeHidden()
  await expect
    .poll(() => page.evaluate(() => (window.history.state as { sheet?: boolean } | null)?.sheet))
    .not.toBe(true)

  // Make it due: the reminder two minutes ago in the member's zone, created (and the task's session
  // started) earlier; then tick step 6.
  const user = `(select id from auth.users where email = '${email}')`
  execFileSync(
    'psql',
    [
      dbUrl as string,
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      `update public.sessions s set starts_at = s.starts_at - interval '3 hours'
         where s.user_id = ${user};`,
      '-c',
      `update public.reminders r
         set local_time = date_trunc('minute', (now() at time zone p.time_zone) - interval '2 minutes')::time,
             created_at = now() - interval '3 hours'
         from public.memberships m, public.profiles p
         where m.id = r.membership_id and p.id = m.user_id and m.user_id = ${user};`,
      '-c',
      'select private.tick_step_6_reminders();',
    ],
    { stdio: 'pipe' },
  )

  await page.goto(`/today?g=${groupId}`)
  const bell = page.getByRole('button', { name: /^Notifications/ })
  await expect(bell).toHaveAccessibleName('Notifications, 1 unread')
  await bell.click()
  const reminder = page.getByRole('button', {
    name: /^Grocery run o'clock\. Proofy says: snap it\./,
  })
  await expect(reminder).toContainText('Alarm Crew')
  await reminder.click()
  await expect(page).toHaveURL(new RegExp(`/today\\?g=${groupId}$`))
})

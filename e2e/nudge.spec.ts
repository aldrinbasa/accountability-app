import { execFileSync } from 'node:child_process'
import { expect, test } from './support/fixtures'
import { createFirstGroup, signUp } from './support/members'

/**
 * Story 6.5 against the local stack. A member adds a task due today; psql then moves them to the
 * `Etc/GMT±N` zone where it is 19:xx right now, puts the task's deadline and session on that local
 * day (started three hours ago) and runs the nudge step in the same transaction (one `now()`, so the
 * hour cannot roll over in between). The bell shows "Grocery run is still due today" with the group
 * and opens Today in that group.
 */
test('19:00 nudge: a task still due at 19:00 local fills the bell and opens Today', async ({
  page,
}) => {
  const dbUrl = process.env.DB_URL
  test.skip(!dbUrl, 'needs DB_URL (the local stack database; CI exports it)')

  const email = await signUp(page, { name: 'Niko' })
  const groupId = await createFirstGroup(page, 'Nudge Crew')

  await page.getByRole('button', { name: 'Add a habit or task' }).click()
  const sheet = page.getByRole('dialog', { name: 'Add a habit or task' })
  await sheet.getByRole('radio', { name: 'Task' }).click()
  await sheet.getByRole('radio', { name: 'Groceries' }).first().click()
  await sheet.getByRole('textbox', { name: 'Name' }).fill('Grocery run')
  await sheet.getByRole('radio', { name: 'Today' }).click()
  await sheet
    .locator('form')
    .filter({ has: page.getByRole('textbox', { name: 'Name' }) })
    .getByRole('button', { name: 'Save' })
    .click()
  await expect(sheet).toBeHidden()
  await expect
    .poll(() => page.evaluate(() => (window.history.state as { sheet?: boolean } | null)?.sheet))
    .not.toBe(true)

  execFileSync(
    'psql',
    [
      dbUrl as string,
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      `do $$
       declare
         v_uid uuid := (select id from auth.users where email = '${email}');
         v_r integer := ((19 - extract(hour from now() at time zone 'UTC')::integer) + 24) % 24;
         v_offset integer := case when v_r > 14 then v_r - 24 else v_r end;
         v_tz text := case
           when v_offset = 0 then 'Etc/GMT'
           when v_offset > 0 then 'Etc/GMT-' || v_offset
           else 'Etc/GMT+' || (-v_offset)
         end;
         v_day date := (now() at time zone v_tz)::date;
       begin
         update public.profiles set time_zone = v_tz, pending_time_zone = null, pending_week_start = null
           where id = v_uid;
         update public.commitments
           set deadline = v_day, deadline_day_starts_at = (v_day::timestamp at time zone v_tz)
           where user_id = v_uid and kind = 'task';
         update public.sessions s
           set starts_at = now() - interval '3 hours',
               ends_at = ((v_day + 1)::timestamp at time zone v_tz)
           where s.user_id = v_uid;
         perform private.tick_step_6_nudges();
       end $$;`,
    ],
    { stdio: 'pipe' },
  )

  await page.goto(`/today?g=${groupId}`)
  const bell = page.getByRole('button', { name: /^Notifications/ })
  await expect(bell).toHaveAccessibleName('Notifications, 1 unread')
  await bell.click()
  const nudge = page.getByRole('button', { name: /^Grocery run is still due today/ })
  await expect(nudge).toContainText('Nudge Crew')
  await nudge.click()
  await expect(page).toHaveURL(new RegExp(`/today\\?g=${groupId}$`))
})

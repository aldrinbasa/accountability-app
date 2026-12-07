import { expect, test } from './support/fixtures'
import { createFirstGroup, readInviteCode, signUp, tab } from './support/members'

// Story 7.2: a member deletes their own account (both accounts are made by this test).
test('a member deletes their account; the friend sees "Deleted member" and becomes admin', async ({
  page,
  newPhone,
}) => {
  await signUp(page, { name: 'Ari' })
  const groupId = await createFirstGroup(page, 'Gone Crew')
  const code = await readInviteCode(page)

  const friend = await newPhone()
  await signUp(friend, { name: 'Bo', start: `/join/${code}` })
  await friend.getByRole('button', { name: 'Join', exact: true }).click()
  await expect(friend).toHaveURL(new RegExp(`/today\\?g=${groupId}$`))

  // Ari: Me > Settings > Delete account.
  await tab(page, 'Me').click()
  await page.getByRole('link', { name: 'Settings' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
  await page.getByRole('button', { name: 'Delete account' }).click()
  const sheet = page.getByRole('dialog', { name: 'Delete your account?' })
  await expect(
    sheet.getByText(
      'Your photos, plans and scores go for good. Admin roles pass to the longest-standing member.',
    ),
  ).toBeVisible()
  const field = sheet.getByLabel('Type DELETE to confirm')
  const confirm = sheet.getByRole('button', { name: 'Delete account' })

  // Lowercase never deletes.
  await field.fill('delete')
  await expect(confirm).toHaveAttribute('aria-disabled', 'true')
  await field.press('Enter')
  await expect(field).toBeFocused()
  await expect(sheet).toBeVisible()

  await field.fill('DELETE')
  await expect(confirm).not.toHaveAttribute('aria-disabled')
  await confirm.click()
  await expect(page).toHaveURL(/\/signin/)
  await expect(page.getByText('Account deleted.')).toBeVisible()

  // Bo: the leave reads as a deleted member's, and Bo is admin now.
  await friend.goto(`/feed?g=${groupId}`)
  await expect(friend.getByText("Deleted member left. You're admin now.")).toBeVisible()
  await expect(friend.getByText(/Ari/)).toHaveCount(0)
})

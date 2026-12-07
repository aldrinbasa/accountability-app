import { expect, test } from './support/fixtures'
import { createFirstGroup, signUp, tab } from './support/members'

// Story 7.7: the privacy policy and terms, signed out from the sign-in line, signed in from
// Me > Settings. Neither page shows the tabs; Back returns to the screen that opened it.
test('privacy policy and terms open signed out and from Me > Settings', async ({ page }) => {
  await page.goto('/signin')
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in to Proofy' })).toBeVisible()
  await expect(
    page.getByText('By continuing you agree to the Terms and Privacy policy.'),
  ).toBeVisible()

  await page.getByRole('link', { name: 'Privacy policy' }).click()
  await expect(page).toHaveURL(/\/privacy$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Privacy policy' })).toBeVisible()
  await expect(page.getByText(/full size for 90 days/)).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Back' }).click()
  await expect(page).toHaveURL(/\/signin$/)

  await page.getByRole('link', { name: 'Terms', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Terms' })).toBeVisible()
  await expect(page.getByText(/taken live with the camera in the app/)).toBeVisible()
  await page.getByRole('button', { name: 'Back' }).click()
  await expect(page).toHaveURL(/\/signin$/)

  // A typed address, opened cold: still the page, no sign-in redirect.
  await page.goto('/terms')
  await expect(page.getByRole('heading', { level: 1, name: 'Terms' })).toBeVisible()

  // Signed in: Me > Settings lists both.
  await signUp(page, { name: 'Lex' })
  await createFirstGroup(page, 'Fine Print')
  await tab(page, 'Me').click()
  await page.getByRole('link', { name: 'Settings' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()

  await page.getByRole('link', { name: 'Privacy policy' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Privacy policy' })).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Back' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()

  await page.getByRole('link', { name: 'Terms', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Terms' })).toBeVisible()
  await page.getByRole('button', { name: 'Back' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
})

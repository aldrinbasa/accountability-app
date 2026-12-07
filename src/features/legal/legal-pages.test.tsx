import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { formatLegalDate, LEGAL_CONTACT_EMAIL, LEGAL_LAST_UPDATED } from '@/domain/legal'
import { createFakeBackend, renderRoutes, stubInstalled } from '@/test/fake-backend'

beforeEach(() => stubInstalled())

const signedOut = () => createFakeBackend(null)

async function openPage(path: '/privacy' | '/terms', backend = createFakeBackend()) {
  const result = renderRoutes([path], backend)
  const name = path === '/privacy' ? 'Privacy policy' : 'Terms'
  const heading = await screen.findByRole('heading', { level: 1, name })
  return { ...result, heading }
}

function textOf(): string {
  return document.body.textContent ?? ''
}

describe('formatLegalDate', () => {
  it('reads an ISO date as day, month name, year', () => {
    expect(formatLegalDate('2026-12-08')).toBe('8 December 2026')
    expect(formatLegalDate('2027-01-31')).toBe('31 January 2027')
  })
})

describe.each(['/privacy', '/terms'] as const)('%s (Story 7.7)', (path) => {
  it('renders signed out, with no redirect and no tabs', async () => {
    const { router } = await openPage(path, signedOut())
    expect(router.state.location.pathname).toBe(path)
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument()
  })

  it('renders signed in, with no tabs', async () => {
    const { router } = await openPage(path)
    expect(router.state.location.pathname).toBe(path)
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
  })

  it('shows the last-updated date and the contact email as a mail link', async () => {
    await openPage(path, signedOut())
    expect(
      screen.getByText(`Last updated ${formatLegalDate(LEGAL_LAST_UPDATED)}`),
    ).toBeInTheDocument()
    const contact = screen.getByRole('link', { name: LEGAL_CONTACT_EMAIL })
    expect(contact).toHaveAttribute('href', `mailto:${LEGAL_CONTACT_EMAIL}`)
  })

  it('uses "habit" and never the internal words', async () => {
    await openPage(path, signedOut())
    expect(textOf()).not.toMatch(/commitment|\bfake\b|\breal\b/i)
  })

  it('Back, opened cold and signed out, goes to sign-in', async () => {
    const user = userEvent.setup()
    const { router } = await openPage(path, signedOut())
    await user.click(screen.getByRole('button', { name: 'Back' }))
    await screen.findByRole('heading', { level: 1, name: 'Sign in to Proofy' })
    expect(router.state.location.pathname).toBe('/signin')
  })

  it('Back, opened cold and signed in, goes into the app', async () => {
    const user = userEvent.setup()
    const { router } = await openPage(path)
    await user.click(screen.getByRole('button', { name: 'Back' }))
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/today'))
  })
})

describe('Privacy policy content (Story 7.7)', () => {
  it('states what is stored, who sees it, where it lives, retention, no ads and how to delete', async () => {
    await openPage('/privacy', signedOut())
    const text = textOf()
    // What is stored.
    for (const item of [
      'email address',
      'display name, profile photo and time zone',
      'habits, tasks',
      'the photo, its caption',
      'your votes',
      'Notifications sent to you',
      'push token',
    ]) {
      expect(text).toContain(item)
    }
    // Who can see it.
    expect(text).toContain('only the current members of the same group')
    expect(text).toContain('Votes are never shown one by one, only the totals.')
    // Where it lives.
    for (const service of ['Supabase', 'Vercel', 'Resend', 'Apple, Google, Mozilla or Microsoft']) {
      expect(text).toContain(service)
    }
    // Retention, from Stories 7.1, 6.2 and 7.4.
    expect(text).toContain('full size for 90 days')
    expect(text).toContain('about 360 pixels wide')
    expect(text).toContain('for as long as your account exists')
    expect(text).toContain('removed after 7 days')
    expect(text).toContain('Notifications: 30 days.')
    expect(text).toContain('Backups: 30 days.')
    // No ads, no third-party analytics.
    expect(text).toContain('no ads and uses no third-party analytics')
    // Delete everything.
    expect(text).toContain('Me > Settings > Delete account. It takes effect at once')
    for (const title of [
      'What Proofy stores',
      'Who can see it',
      'Where it lives',
      'How long it is kept',
      'No ads, no tracking',
      'Delete everything',
      'Contact',
    ]) {
      expect(screen.getByRole('heading', { level: 2, name: title })).toBeInTheDocument()
    }
  })
})

describe('Terms content (Story 7.7)', () => {
  it('states the free service, live photos, banned content, group judging, admin removal and abuse removal', async () => {
    await openPage('/terms', signedOut())
    const text = textOf()
    expect(text).toContain('Proofy is free and offered as it is.')
    expect(text).toContain('no guarantee that it is always available')
    expect(text).toContain('taken live with the camera in the app')
    expect(text).toContain('Anything illegal.')
    expect(text).toContain('Abuse: harassment, threats, hate, or sexual content.')
    expect(text).toContain('the group votes on whether it counts')
    expect(text).toContain('admin can remove members')
    expect(text).toContain('Proofy may remove content or accounts that break these terms')
  })

  it('links the privacy policy; Back returns to the terms', async () => {
    const user = userEvent.setup()
    const { router } = await openPage('/terms', signedOut())
    vi.mocked(window.scrollTo).mockClear()
    await user.click(screen.getByRole('link', { name: 'Privacy policy' }))
    await screen.findByRole('heading', { level: 1, name: 'Privacy policy' })
    expect(router.state.location.pathname).toBe('/privacy')
    // A new page starts at the top (LegalLayout's ScrollRestoration).
    expect(window.scrollTo).toHaveBeenCalledWith(0, 0)
    await user.click(screen.getByRole('button', { name: 'Back' }))
    await screen.findByRole('heading', { level: 1, name: 'Terms' })
    expect(router.state.location.pathname).toBe('/terms')
  })
})

describe('Sign-in consent line (Story 7.7)', () => {
  it('reads "By continuing you agree to the Terms and Privacy policy." with both linked; Back returns', async () => {
    const user = userEvent.setup()
    const { router } = renderRoutes(['/signin'], signedOut())
    await screen.findByRole('heading', { level: 1, name: 'Sign in to Proofy' })
    const line = screen.getByText((_, node) => {
      return (
        node?.tagName === 'P' &&
        node.textContent === 'By continuing you agree to the Terms and Privacy policy.'
      )
    })
    expect(within(line).getByRole('link', { name: 'Terms' })).toHaveAttribute('href', '/terms')
    expect(within(line).getByRole('link', { name: 'Privacy policy' })).toHaveAttribute(
      'href',
      '/privacy',
    )

    await user.click(within(line).getByRole('link', { name: 'Privacy policy' }))
    const heading = await screen.findByRole('heading', { level: 1, name: 'Privacy policy' })
    expect(router.state.location.pathname).toBe('/privacy')
    // Moved here in-app: the heading takes focus.
    expect(heading).toHaveFocus()

    await user.click(screen.getByRole('button', { name: 'Back' }))
    await screen.findByRole('heading', { level: 1, name: 'Sign in to Proofy' })
    expect(router.state.location.pathname).toBe('/signin')
  })
})

describe('Me > Settings rows (Story 7.7)', () => {
  it('lists Privacy policy and Terms; each opens its page and Back returns to Settings', async () => {
    const user = userEvent.setup()
    const { router } = renderRoutes(['/today', '/me/settings'], createFakeBackend(), {
      initialIndex: 1,
    })
    await screen.findByRole('heading', { level: 1, name: 'Settings' })

    vi.mocked(window.scrollTo).mockClear()
    await user.click(screen.getByRole('link', { name: 'Privacy policy' }))
    await screen.findByRole('heading', { level: 1, name: 'Privacy policy' })
    // Opened from a scrolled Settings: the page starts at the top.
    expect(window.scrollTo).toHaveBeenCalledWith(0, 0)
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Back' }))
    await screen.findByRole('heading', { level: 1, name: 'Settings' })
    expect(router.state.location.pathname).toBe('/me/settings')

    await user.click(screen.getByRole('link', { name: 'Terms' }))
    await screen.findByRole('heading', { level: 1, name: 'Terms' })
    await user.click(screen.getByRole('button', { name: 'Back' }))
    await screen.findByRole('heading', { level: 1, name: 'Settings' })
    expect(router.state.location.pathname).toBe('/me/settings')
  })
})

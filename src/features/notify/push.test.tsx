import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { PUSH_ASK_DECLINED_KEY, PUSH_HINT_DISMISSED_KEY, resetPushMemory } from '@/data/push'
import { createFakeBackend, renderRoutes, stubInstalled } from '@/test/fake-backend'
import { createFakePush } from '@/test/fake-push'
import { waitForGroupInUrl } from '@/test/router'
import { dismissToast } from '@/ui/toast'
import { Toaster } from '@/ui/toaster'

const ASK_BODY =
  'Want a ping for your reminders, votes and results? Misses never get pushed to anyone.'
const OFF_HINT =
  "Notifications are off. No nudges, no 'you've been overtaken'. Everything still shows up here, you just have to look."
const BANNER = 'Reminders need Proofy on your home screen.'

beforeEach(() => {
  resetPushMemory()
  stubInstalled()
})

afterEach(() => {
  dismissToast()
})

function renderSettings(
  push = createFakePush({ state: 'default' }),
  backend = createFakeBackend(),
) {
  render(<Toaster />)
  return { ...renderRoutes(['/me/settings?g=group-1'], backend, { push }), push, backend }
}

async function deviceRow(status: string) {
  return screen.findByRole('button', { name: `Push on this device, ${status}` })
}

describe('Me > Settings: Notifications (Story 6.1)', () => {
  it('Off: the Sticky asks in place; only "Turn on" calls the OS prompt, then subscribes and saves', async () => {
    const user = userEvent.setup()
    const { push, backend } = renderSettings()
    await user.click(await deviceRow('Off'))

    const ask = await screen.findByRole('region', { name: 'NOTIFICATIONS' })
    expect(ask).toHaveAccessibleDescription(ASK_BODY)
    expect(ask).toHaveFocus()
    expect(push.requestPermission).not.toHaveBeenCalled()

    await user.click(within(ask).getByRole('button', { name: 'Turn on' }))
    expect(push.requestPermission).toHaveBeenCalledTimes(1)
    await waitFor(() =>
      expect(backend.savePushSubscription).toHaveBeenCalledWith(push.subscription),
    )
    expect(await screen.findByText('Notifications are on.')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'NOTIFICATIONS' })).not.toBeInTheDocument()
    expect(await screen.findByText('On')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Push on this device/ })).not.toBeInTheDocument()
  })

  it('"Not now": no OS prompt, the ask is remembered on this device, focus goes back to the row', async () => {
    const user = userEvent.setup()
    const { push } = renderSettings()
    const row = await deviceRow('Off')
    await user.click(row)
    const ask = await screen.findByRole('region', { name: 'NOTIFICATIONS' })
    await user.click(within(ask).getByRole('button', { name: 'Not now' }))

    expect(screen.queryByRole('region', { name: 'NOTIFICATIONS' })).not.toBeInTheDocument()
    expect(push.requestPermission).not.toHaveBeenCalled()
    expect(localStorage.getItem(PUSH_ASK_DECLINED_KEY)).not.toBeNull()
    await waitFor(() => expect(row).toHaveFocus())
  })

  it('a refusal at the OS prompt leaves the row Blocked; nothing is saved', async () => {
    const user = userEvent.setup()
    const { backend } = renderSettings(createFakePush({ state: 'default', permission: 'denied' }))
    await user.click(await deviceRow('Off'))
    await user.click(await screen.findByRole('button', { name: 'Turn on' }))
    expect(await deviceRow('Blocked')).toBeInTheDocument()
    expect(backend.savePushSubscription).not.toHaveBeenCalled()
  })

  it('a failed subscribe after "Allow" shows the error toast', async () => {
    const user = userEvent.setup()
    const push = createFakePush({ state: 'default' })
    vi.mocked(push.createSubscription).mockRejectedValueOnce(new Error('push service error'))
    renderSettings(push)
    await user.click(await deviceRow('Off'))
    await user.click(await screen.findByRole('button', { name: 'Turn on' }))
    expect(
      await screen.findByText("Couldn't turn on notifications. Try again later."),
    ).toBeInTheDocument()
  })

  it('Blocked: the row opens the system-settings steps for this device', async () => {
    const user = userEvent.setup()
    renderSettings(createFakePush({ state: 'denied', helpPlatform: 'ios' }))
    await user.click(await deviceRow('Blocked'))
    const sheet = await screen.findByRole('dialog', { name: 'Turn notifications back on' })
    expect(sheet).toHaveAccessibleDescription(
      "Notifications are blocked for Proofy, so you won't be asked again. To turn them on:",
    )
    expect(within(sheet).getByText('Tap Notifications, then Proofy.')).toBeInTheDocument()
    await user.click(within(sheet).getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('Needs home screen: the install banner copy instead of any prompt', async () => {
    const user = userEvent.setup()
    // A Safari tab is not installed, so the guide stays open.
    localStorage.clear()
    const { push, router } = renderSettings(createFakePush({ state: 'needs_install' }))
    await user.click(await deviceRow('Needs home screen'))
    expect(await screen.findByText(BANNER)).toBeInTheDocument()
    expect(push.requestPermission).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Show me how' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/install'))
  })

  it('Not available here: a plain row', async () => {
    renderSettings(createFakePush({ state: 'unsupported' }))
    expect(await screen.findByText('Not available here')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Push on this device/ })).not.toBeInTheDocument()
  })
})

function renderToday(push: ReturnType<typeof createFakePush>) {
  render(<Toaster />)
  return renderRoutes(['/today'], createFakeBackend(), { push })
}

describe('Today: push-off Hint (Story 6.1)', () => {
  it('stays away while push is undecided and never declined (nothing asks on launch)', async () => {
    const push = createFakePush({ state: 'default' })
    const { router } = renderToday(push)
    await waitForGroupInUrl(router)
    expect(await screen.findByRole('heading', { level: 1 })).toBeInTheDocument()
    expect(screen.queryByText(OFF_HINT)).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'NOTIFICATIONS' })).not.toBeInTheDocument()
    expect(push.requestPermission).not.toHaveBeenCalled()
  })

  it('after a "Not now", shows the Hint; "Turn on" swaps it for the ask in place', async () => {
    localStorage.setItem(PUSH_ASK_DECLINED_KEY, new Date().toISOString())
    const user = userEvent.setup()
    const push = createFakePush({ state: 'default' })
    renderToday(push)
    const hint = (await screen.findByText(OFF_HINT)).closest('[data-component="hint"]')
    await user.click(within(hint as HTMLElement).getByRole('button', { name: 'Turn on' }))
    const ask = await screen.findByRole('region', { name: 'NOTIFICATIONS' })
    expect(screen.queryByText(OFF_HINT)).not.toBeInTheDocument()
    expect(push.requestPermission).not.toHaveBeenCalled()

    // "Not now" on the ask hides the Hint for the week too.
    await user.click(within(ask).getByRole('button', { name: 'Not now' }))
    expect(screen.queryByRole('region', { name: 'NOTIFICATIONS' })).not.toBeInTheDocument()
    expect(screen.queryByText(OFF_HINT)).not.toBeInTheDocument()
    expect(localStorage.getItem(PUSH_HINT_DISMISSED_KEY)).not.toBeNull()
  })

  it('blocked: "Turn on" opens the steps; allowing in system settings closes them and the Hint', async () => {
    const user = userEvent.setup()
    const push = createFakePush({ state: 'denied' })
    renderToday(push)
    await user.click(
      within(
        (await screen.findByText(OFF_HINT)).closest('[data-component="hint"]') as HTMLElement,
      ).getByRole('button', { name: 'Turn on' }),
    )
    expect(
      await screen.findByRole('dialog', { name: 'Turn notifications back on' }),
    ).toBeInTheDocument()
    expect(screen.getByText('Tap Permissions, then Notifications.')).toBeInTheDocument()

    push.setState('granted')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.queryByText(OFF_HINT)).not.toBeInTheDocument()
  })

  it('"Not now" hides the Hint for a week', async () => {
    const user = userEvent.setup()
    renderToday(createFakePush({ state: 'denied' }))
    await user.click(
      within(
        (await screen.findByText(OFF_HINT)).closest('[data-component="hint"]') as HTMLElement,
      ).getByRole('button', { name: 'Not now' }),
    )
    expect(screen.queryByText(OFF_HINT)).not.toBeInTheDocument()
    expect(localStorage.getItem(PUSH_HINT_DISMISSED_KEY)).not.toBeNull()
  })

  it('never shows for granted, needs_install or unsupported', async () => {
    localStorage.setItem(PUSH_ASK_DECLINED_KEY, new Date().toISOString())
    for (const state of ['granted', 'needs_install', 'unsupported'] as const) {
      const { unmount } = renderToday(createFakePush({ state }))
      expect(await screen.findByRole('heading', { level: 1 })).toBeInTheDocument()
      expect(screen.queryByText(OFF_HINT)).not.toBeInTheDocument()
      unmount()
    }
  })
})

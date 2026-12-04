import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { BackendError } from '@/domain/error-codes'
import { DEFAULT_NOTIFICATION_PREFS } from '@/domain/notification-prefs'
import { resetPushMemory } from '@/data/push'
import { createFakeBackend, renderRoutes, stubInstalled } from '@/test/fake-backend'
import { createFakePush } from '@/test/fake-push'
import { dismissToast } from '@/ui/toast'
import { Toaster } from '@/ui/toaster'

const LABELS = [
  '19:00 nudge',
  'Votes to cast',
  'Vote results',
  'Someone passed you',
  'Weekly winner',
] as const
const BLOCKED = 'Push is blocked on this device. These still show in your notifications list.'
const BANNER = 'Reminders need Proofy on your home screen.'

function setOnline(online: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online })
}

beforeEach(() => {
  resetPushMemory()
  stubInstalled()
  setOnline(true)
})

afterEach(() => {
  dismissToast()
  setOnline(true)
})

function renderSettings(
  push = createFakePush({ state: 'granted' }),
  backend = createFakeBackend(),
) {
  render(<Toaster />)
  return { ...renderRoutes(['/me/settings?g=group-1'], backend, { push }), push, backend }
}

function toggle(label: string) {
  return screen.findByRole('switch', { name: label })
}

describe('Me > Settings: notification toggles (Story 6.8)', () => {
  it('lists the five toggles in order, all on by default, then My reminders and the meta note', async () => {
    renderSettings()
    await toggle('19:00 nudge')
    const switches = screen.getAllByRole('switch')
    expect(switches.map((s) => s.textContent)).toEqual([...LABELS])
    for (const s of switches) expect(s).toHaveAttribute('aria-checked', 'true')

    const list = switches[0]!.closest('ul')!
    const items = within(list).getAllByRole('listitem')
    expect(items).toHaveLength(6)
    expect(within(items[5]!).getByRole('link', { name: 'My reminders' })).toHaveAttribute(
      'href',
      '/me/reminders?g=group-1',
    )
    expect(screen.getByText('Applies to all your groups.')).toBeInTheDocument()
    expect(screen.queryByText(BLOCKED)).not.toBeInTheDocument()
  })

  it('shows saved prefs', async () => {
    renderSettings(
      undefined,
      createFakeBackend(undefined, {
        notificationPrefs: { ...DEFAULT_NOTIFICATION_PREFS, vote_results: false },
      }),
    )
    expect(await toggle('Vote results')).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByRole('switch', { name: 'Weekly winner' })).toHaveAttribute(
      'aria-checked',
      'true',
    )
  })

  it('a tap anywhere on the row flips it at once and saves it', async () => {
    const user = userEvent.setup()
    const { backend } = renderSettings()
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const save = vi.mocked(backend.setNotificationPref)
    const real = save.getMockImplementation()!
    save.mockImplementationOnce(async (type, enabled) => {
      await gate
      return real(type, enabled)
    })

    const nudge = await toggle('19:00 nudge')
    await user.click(within(nudge).getByText('19:00 nudge'))
    expect(nudge).toHaveAttribute('aria-checked', 'false')
    expect(save).toHaveBeenCalledWith('nudge', false)
    release()
    await waitFor(() => expect(save.mock.results[0]?.value).toBeDefined())
    await save.mock.results[0]!.value
    expect(nudge).toHaveAttribute('aria-checked', 'false')
    await expect(backend.getNotificationPrefs()).resolves.toMatchObject({ nudge: false })
  })

  it('an online failure reverts the toggle; Retry sends the same value again', async () => {
    const user = userEvent.setup()
    const { backend } = renderSettings()
    vi.mocked(backend.setNotificationPref).mockRejectedValueOnce(new BackendError('unknown'))

    const results = await toggle('Vote results')
    await user.click(results)
    await waitFor(() => expect(results).toHaveAttribute('aria-checked', 'true'))
    expect(await screen.findByText("Couldn't save. Try again.")).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(backend.setNotificationPref).toHaveBeenLastCalledWith('vote_results', false)
    await waitFor(() => expect(results).toHaveAttribute('aria-checked', 'false'))
    expect(backend.setNotificationPref).toHaveBeenCalledTimes(2)
  })

  it('offline: nothing is sent, the toggle keeps its value, and the offline toast shows', async () => {
    const user = userEvent.setup()
    const { backend } = renderSettings()
    const winner = await toggle('Weekly winner')
    setOnline(false)
    await user.click(winner)
    expect(await screen.findByText("Couldn't save. You're offline.")).toBeInTheDocument()
    expect(winner).toHaveAttribute('aria-checked', 'true')
    expect(backend.setNotificationPref).not.toHaveBeenCalled()
  })

  it('no response (network): reverts with the offline toast', async () => {
    const user = userEvent.setup()
    const { backend } = renderSettings()
    vi.mocked(backend.setNotificationPref).mockRejectedValueOnce(new BackendError('network'))
    const overtaken = await toggle('Someone passed you')
    await user.click(overtaken)
    expect(await screen.findByText("Couldn't save. You're offline.")).toBeInTheDocument()
    expect(overtaken).toHaveAttribute('aria-checked', 'true')
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
  })

  it('turning one on while push is undecided saves, then the Sticky asks', async () => {
    const user = userEvent.setup()
    const { backend, push } = renderSettings(
      createFakePush({ state: 'default' }),
      createFakeBackend(undefined, {
        notificationPrefs: { ...DEFAULT_NOTIFICATION_PREFS, weekly_winner: false },
      }),
    )
    const winner = await toggle('Weekly winner')
    await user.click(winner)
    expect(winner).toHaveAttribute('aria-checked', 'true')
    expect(await screen.findByRole('region', { name: 'NOTIFICATIONS' })).toBeInTheDocument()
    expect(backend.setNotificationPref).toHaveBeenCalledWith('weekly_winner', true)
    expect(push.requestPermission).not.toHaveBeenCalled()
  })

  it('turning one on in an iPhone tab shows the install banner copy', async () => {
    const user = userEvent.setup()
    renderSettings(
      createFakePush({ state: 'needs_install' }),
      createFakeBackend(undefined, {
        notificationPrefs: { ...DEFAULT_NOTIFICATION_PREFS, nudge: false },
      }),
    )
    await user.click(await toggle('19:00 nudge'))
    expect(await screen.findByText(BANNER)).toBeInTheDocument()
  })

  it('turning one off asks nothing', async () => {
    const user = userEvent.setup()
    const { backend } = renderSettings(createFakePush({ state: 'default' }))
    await user.click(await toggle('Votes to cast'))
    await waitFor(() =>
      expect(backend.setNotificationPref).toHaveBeenCalledWith('votes_to_cast', false),
    )
    await vi.mocked(backend.setNotificationPref).mock.results[0]!.value
    expect(screen.queryByRole('region', { name: 'NOTIFICATIONS' })).not.toBeInTheDocument()
  })

  it('turning one on with push already on asks nothing', async () => {
    const user = userEvent.setup()
    const { backend } = renderSettings(
      createFakePush({ state: 'granted' }),
      createFakeBackend(undefined, {
        notificationPrefs: { ...DEFAULT_NOTIFICATION_PREFS, overtaken: false },
      }),
    )
    const overtaken = await toggle('Someone passed you')
    await user.click(overtaken)
    await waitFor(() => expect(backend.setNotificationPref).toHaveBeenCalledWith('overtaken', true))
    expect(overtaken).toHaveAttribute('aria-checked', 'true')
    expect(screen.queryByRole('region', { name: 'NOTIFICATIONS' })).not.toBeInTheDocument()
  })

  it('push blocked: the toggle still saves and the blocked line shows', async () => {
    const user = userEvent.setup()
    const { backend } = renderSettings(
      createFakePush({ state: 'denied' }),
      createFakeBackend(undefined, {
        notificationPrefs: { ...DEFAULT_NOTIFICATION_PREFS, vote_results: false },
      }),
    )
    expect(await screen.findByText(BLOCKED)).toBeInTheDocument()
    const results = await toggle('Vote results')
    await user.click(results)
    await waitFor(() =>
      expect(backend.setNotificationPref).toHaveBeenCalledWith('vote_results', true),
    )
    expect(results).toHaveAttribute('aria-checked', 'true')
    expect(screen.queryByRole('region', { name: 'NOTIFICATIONS' })).not.toBeInTheDocument()
  })
})

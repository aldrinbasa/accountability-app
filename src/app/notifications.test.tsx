import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BackendError } from '@/domain/error-codes'
import type { AppNotification } from '@/domain/notifications'
import { setStoredFocusedGroup } from '@/data/focused-group'
import { dismissToast } from '@/ui/toast'
import { Toaster } from '@/ui/toaster'
import { resetFocusSwitchNotice } from '@/features/group/focus-switch-notice'
import { createFakeBackend, renderRoutes, TEST_GROUP } from '@/test/fake-backend'
import { createFakePush } from '@/test/fake-push'
import { waitForGroupInUrl } from '@/test/router'

// Friday 4 Dec 2026, 19:30 in Manila (the test profile's zone).
const NOW = new Date('2026-12-04T11:30:00Z')

const OTHER = {
  ...TEST_GROUP,
  id: 'group-2',
  name: 'Sunday Reset',
  joinedAt: '2026-11-15T00:00:00.000Z',
}

function notification(overrides: Partial<AppNotification> = {}): AppNotification {
  return {
    id: 'n-1',
    groupId: TEST_GROUP.id,
    type: 'nudge',
    targetKind: null,
    targetId: null,
    weekStart: null,
    params: { group_name: TEST_GROUP.name, activity_name: 'Study' },
    readAt: null,
    createdAt: '2026-12-04T11:00:00.000Z',
    ...overrides,
  }
}

const NUDGE = notification()
const OVERTAKEN = notification({
  id: 'n-2',
  groupId: OTHER.id,
  type: 'overtaken',
  params: { group_name: OTHER.name, passer_name: 'Marco' },
  createdAt: '2026-12-04T10:00:00.000Z',
})
const READ_WINNER = notification({
  id: 'n-3',
  type: 'weekly_winner',
  targetKind: 'week',
  weekStart: '2026-11-23',
  params: { group_name: TEST_GROUP.name, winner_count: 1 },
  readAt: '2026-11-30T01:00:00.000Z',
  createdAt: '2026-11-30T00:00:00.000Z',
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  resetFocusSwitchNotice()
})

afterEach(() => {
  vi.useRealTimers()
  dismissToast()
})

function renderAt(path: string, options: Parameters<typeof createFakeBackend>[1] = {}) {
  render(<Toaster />)
  const backend = createFakeBackend(undefined, { groups: [TEST_GROUP, OTHER], ...options })
  const push = createFakePush()
  return { ...renderRoutes([path], backend, { push }), push }
}

async function openList(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: /^Notifications/ }))
  return screen.findByRole('heading', { level: 1, name: 'Notifications' })
}

describe('the bell (Story 6.2)', () => {
  it('names the unread count and shows the dot; plain "Notifications" with none', async () => {
    const { router } = renderAt(`/today?g=${TEST_GROUP.id}`, {
      notifications: [NUDGE, OVERTAKEN, READ_WINNER],
    })
    await waitForGroupInUrl(router, TEST_GROUP.id)
    expect(
      await screen.findByRole('button', { name: 'Notifications, 2 unread' }),
    ).toBeInTheDocument()
    expect(
      document.querySelector('[data-component="notification-bell"] [aria-hidden="true"]'),
    ).not.toBeNull()
  })

  it('reads "Notifications" with nothing unread, on every tab but not on pushed screens', async () => {
    const user = userEvent.setup()
    const { router } = renderAt(`/me?g=${TEST_GROUP.id}`, { notifications: [READ_WINNER] })
    await waitForGroupInUrl(router, TEST_GROUP.id)
    expect(await screen.findByRole('button', { name: 'Notifications' })).toBeInTheDocument()
    await user.click(screen.getByRole('link', { name: 'Settings' }))
    await screen.findByRole('heading', { level: 1, name: 'Settings' })
    expect(screen.queryByRole('button', { name: /^Notifications/ })).toBeNull()
  })
})

describe('the Notifications list (Story 6.2)', () => {
  it('lists rows newest first with group and time; opening marks nothing read', async () => {
    const user = userEvent.setup()
    const { router, backend } = renderAt(`/today?g=${TEST_GROUP.id}`, {
      notifications: [READ_WINNER, OVERTAKEN, NUDGE],
    })
    await waitForGroupInUrl(router, TEST_GROUP.id)
    await openList(user)
    expect(router.state.location.pathname).toBe('/notifications')
    const rows = await screen.findAllByRole('button', { name: /·/ })
    expect(rows.map((row) => row.textContent)).toEqual([
      'Study is still due todayGym Rats · 19:00, unread',
      'Marco just passed you on Sunday Reset.Sunday Reset · 18:00, unread',
      'Gym Rats has a winner. Come see who.Gym Rats · Mon 08:00',
    ])
    expect(backend.markNotificationRead).not.toHaveBeenCalled()
  })

  it('shows "All quiet." with no rows', async () => {
    const user = userEvent.setup()
    const { router } = renderAt(`/today?g=${TEST_GROUP.id}`)
    await waitForGroupInUrl(router, TEST_GROUP.id)
    await openList(user)
    expect(await screen.findByText('All quiet.')).toBeInTheDocument()
    expect(screen.getByText('Votes, results and nudges show up here too.')).toBeInTheDocument()
  })

  it('shows the skeleton while loading, then the load-failed state with Try again', async () => {
    const backend = createFakeBackend(undefined, { groups: [TEST_GROUP] })
    let fail: (error: unknown) => void = () => {}
    vi.mocked(backend.listNotifications).mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject
        }),
    )
    render(<Toaster />)
    renderRoutes(['/notifications'], backend)
    expect(await screen.findByText('Loading')).toBeInTheDocument()
    expect(document.querySelectorAll('[data-component="notifications-skeleton"] > *')).toHaveLength(
      5,
    )
    vi.mocked(backend.listNotifications).mockRejectedValueOnce(new BackendError('network'))
    await act(async () => fail(new BackendError('network')))
    expect(await screen.findByText("Can't reach Proofy right now.")).toBeInTheDocument()
    expect(screen.getByText('Check your signal and try again.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })

  it('a row tap marks it read first, then opens its route in the same group', async () => {
    const user = userEvent.setup()
    const { router, backend } = renderAt(`/today?g=${TEST_GROUP.id}`, {
      notifications: [NUDGE, OVERTAKEN],
    })
    await waitForGroupInUrl(router, TEST_GROUP.id)
    await openList(user)
    await user.click(await screen.findByRole('button', { name: /^Study is still due today/ }))
    expect(backend.markNotificationRead).toHaveBeenCalledWith('n-1')
    await waitFor(() => expect(router.state.location.pathname).toBe('/today'))
    await waitForGroupInUrl(router, TEST_GROUP.id)
    expect(
      await screen.findByRole('button', { name: 'Notifications, 1 unread' }),
    ).toBeInTheDocument()
    expect(screen.queryByText(/^Switched to/)).toBeNull()
  })

  it('a row from another current group switches focus with "Switched to {Group}."', async () => {
    const user = userEvent.setup()
    setStoredFocusedGroup(TEST_GROUP.id)
    const { router } = renderAt(`/today?g=${TEST_GROUP.id}`, { notifications: [OVERTAKEN] })
    await waitForGroupInUrl(router, TEST_GROUP.id)
    await openList(user)
    await user.click(await screen.findByRole('button', { name: /^Marco just passed you/ }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/board'))
    await waitForGroupInUrl(router, OTHER.id)
    expect(await screen.findByText('Switched to Sunday Reset.')).toBeInTheDocument()
  })

  it("a row from a group the member left says they're not in it anymore", async () => {
    const user = userEvent.setup()
    const left = notification({
      id: 'n-9',
      groupId: 'group-old',
      params: { group_name: 'Old Crew', activity_name: 'Run' },
    })
    const { router } = renderAt(`/today?g=${TEST_GROUP.id}`, {
      notifications: [left],
      ended: [
        {
          membershipId: 'm-old',
          groupId: 'group-old',
          name: 'Old Crew',
          endReason: 'left',
          endedAt: '2026-12-01T00:00:00.000Z',
        },
      ],
    })
    await waitForGroupInUrl(router, TEST_GROUP.id)
    await openList(user)
    await user.click(await screen.findByRole('button', { name: /^Run is still due today/ }))
    expect(await screen.findByText("You're not in Old Crew anymore.")).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Go to Today' })).toBeInTheDocument()
    expect(screen.queryByText(/^Switched to/)).toBeNull()
  })

  it('a row whose vote is gone opens the Feed with "That\'s already wrapped up."', async () => {
    const user = userEvent.setup()
    const gone = notification({
      id: 'n-5',
      type: 'votes_to_cast',
      targetKind: 'challenge',
      targetId: 'challenge-gone',
      params: {
        group_name: TEST_GROUP.name,
        challenger_name: 'Lena',
        owner_name: 'Dev',
        activity_name: 'Study',
      },
    })
    const { router } = renderAt(`/today?g=${TEST_GROUP.id}`, { notifications: [gone] })
    await waitForGroupInUrl(router, TEST_GROUP.id)
    await openList(user)
    await user.click(await screen.findByRole('button', { name: /^Lena questioned/ }))
    expect(await screen.findByText("That's already wrapped up.")).toBeInTheDocument()
    await waitFor(() => expect(router.state.location.pathname).toBe('/feed'))
  })

  it('a mark that fails puts the row and the count back', async () => {
    const user = userEvent.setup()
    const { router, backend } = renderAt(`/today?g=${TEST_GROUP.id}`, { notifications: [NUDGE] })
    await waitForGroupInUrl(router, TEST_GROUP.id)
    await openList(user)
    await screen.findByRole('button', { name: /^Study is still due today/ })
    // Offline from here: the mark and every refetch fail.
    vi.mocked(backend.markNotificationRead).mockRejectedValueOnce(new BackendError('network'))
    vi.mocked(backend.listNotifications).mockRejectedValue(new BackendError('network'))
    vi.mocked(backend.countUnreadNotifications).mockRejectedValue(new BackendError('network'))
    await user.click(screen.getByRole('button', { name: /^Study is still due today/ }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/today'))
    await waitFor(() => expect(backend.markNotificationRead).toHaveBeenCalledWith('n-1'))
    expect(
      await screen.findByRole('button', { name: 'Notifications, 1 unread' }),
    ).toBeInTheDocument()
  })

  it('"Show older" loads the next 50', async () => {
    const user = userEvent.setup()
    const many = Array.from({ length: 60 }, (_, index) =>
      notification({
        id: `n-${String(index).padStart(3, '0')}`,
        createdAt: new Date(NOW.getTime() - (index + 1) * 60_000).toISOString(),
        readAt: NOW.toISOString(),
      }),
    )
    const { router } = renderAt(`/today?g=${TEST_GROUP.id}`, { notifications: many })
    await waitForGroupInUrl(router, TEST_GROUP.id)
    await openList(user)
    const rows = () => document.querySelectorAll('[data-component="notification-row"]')
    await waitFor(() => expect(rows()).toHaveLength(50))
    await user.click(screen.getByRole('button', { name: 'Show older' }))
    await waitFor(() => expect(rows()).toHaveLength(60))
    expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull()
  })

  it('the bell refetches its count when another tab opens', async () => {
    const user = userEvent.setup()
    const { router, backend } = renderAt(`/today?g=${TEST_GROUP.id}`)
    await waitForGroupInUrl(router, TEST_GROUP.id)
    await screen.findByRole('button', { name: 'Notifications' })
    vi.mocked(backend.countUnreadNotifications).mockResolvedValue(4)
    await user.click(
      within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Board' }),
    )
    expect(
      await screen.findByRole('button', { name: 'Notifications, 4 unread' }),
    ).toBeInTheDocument()
  })

  it('back returns to the tab the bell was opened from', async () => {
    const user = userEvent.setup()
    const { router } = renderAt(`/board?g=${TEST_GROUP.id}`)
    await waitForGroupInUrl(router, TEST_GROUP.id)
    await openList(user)
    await user.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/board'))
    expect(new URLSearchParams(router.state.location.search).get('g')).toBe(TEST_GROUP.id)
  })

  it('a push the worker showed refetches the bell count and the open list', async () => {
    const user = userEvent.setup()
    const { router, backend, push } = renderAt(`/today?g=${TEST_GROUP.id}`)
    await waitForGroupInUrl(router, TEST_GROUP.id)
    await screen.findByRole('button', { name: 'Notifications' })
    const counts = vi.mocked(backend.countUnreadNotifications).mock.calls.length
    const todays = vi.mocked(backend.getTodayItems).mock.calls.length
    act(() => push.pushReceived())
    await waitFor(() =>
      expect(vi.mocked(backend.countUnreadNotifications).mock.calls.length).toBeGreaterThan(counts),
    )
    // The focused group's Today refetches too (AD-12).
    await waitFor(() =>
      expect(vi.mocked(backend.getTodayItems).mock.calls.length).toBeGreaterThan(todays),
    )
    expect(vi.mocked(backend.getTodayItems).mock.calls.at(-1)?.[0]).toBe(TEST_GROUP.id)
    await openList(user)
    await screen.findByText('All quiet.')
    const lists = vi.mocked(backend.listNotifications).mock.calls.length
    act(() => push.pushReceived())
    await waitFor(() =>
      expect(vi.mocked(backend.listNotifications).mock.calls.length).toBeGreaterThan(lists),
    )
  })
})

describe('focus from a link (Story 6.2)', () => {
  it('an in-place push open into another group says "Switched to {Group}."', async () => {
    setStoredFocusedGroup(TEST_GROUP.id)
    const { router, push } = renderAt(`/today?g=${TEST_GROUP.id}`)
    await waitForGroupInUrl(router, TEST_GROUP.id)
    // The app's own handler is in App; here the shell's notice is armed the same way.
    const { armFocusSwitchNotice } = await import('@/features/group/focus-switch-notice')
    await act(async () => {
      armFocusSwitchNotice(OTHER.id)
      await router.navigate(`/board?g=${OTHER.id}`)
    })
    expect(await screen.findByText('Switched to Sunday Reset.')).toBeInTheDocument()
    void push
  })

  it('a link into the focused group says nothing', async () => {
    setStoredFocusedGroup(TEST_GROUP.id)
    const { router } = renderAt(`/board?g=${TEST_GROUP.id}`)
    await waitForGroupInUrl(router, TEST_GROUP.id)
    await screen.findByRole('heading', { level: 1 })
    expect(screen.queryByText(/^Switched to/)).toBeNull()
    const main = screen.getByRole('main')
    expect(within(main).queryByText(/anymore/)).toBeNull()
  })
})

import { act, renderHook } from '@testing-library/react'
import {
  clearPushForSignOut,
  dropPushOnSessionEnd,
  finishPushSignOut,
  PUSH_SYNC_KEY,
  resetPushMemory,
  syncPushSubscription,
} from '@/data/push'
import { useAuthActions } from '@/data/auth-session'
import { createFakeBackend, TEST_USER, withBackend } from '@/test/fake-backend'
import { createFakePush, fakeSubscription } from '@/test/fake-push'

const NOW = new Date('2026-12-04T10:00:00Z')
const HOURS = 3_600_000

function record(userId: string, endpoint: string, at: Date = NOW) {
  localStorage.setItem(PUSH_SYNC_KEY, JSON.stringify({ userId, endpoint, at: at.toISOString() }))
}

function storedRecord() {
  const raw = localStorage.getItem(PUSH_SYNC_KEY)
  return raw ? (JSON.parse(raw) as { userId: string; endpoint: string; at: string }) : null
}

beforeEach(() => resetPushMemory())

describe('syncPushSubscription (Story 6.1)', () => {
  it('does nothing unless push is granted', async () => {
    const push = createFakePush({ state: 'default' })
    const backend = createFakeBackend()
    expect(await syncPushSubscription(push, backend, 'u1', NOW)).toBe('skipped')
    expect(push.createSubscription).not.toHaveBeenCalled()
    expect(backend.savePushSubscription).not.toHaveBeenCalled()
  })

  it('re-creates a missing subscription and saves it', async () => {
    const push = createFakePush({ state: 'granted' })
    const backend = createFakeBackend()
    record('u1', 'https://push.test/dropped', new Date(NOW.getTime() - HOURS))
    expect(await syncPushSubscription(push, backend, 'u1', NOW)).toBe('saved')
    expect(push.createSubscription).toHaveBeenCalledTimes(1)
    expect(backend.savePushSubscription).toHaveBeenCalledWith(push.subscription)
    // The dropped endpoint's row is replaced.
    expect(backend.deletePushSubscription).toHaveBeenCalledWith('https://push.test/dropped')
    expect(storedRecord()).toEqual({
      userId: 'u1',
      endpoint: push.subscription?.endpoint,
      at: NOW.toISOString(),
    })
  })

  it('saves the same endpoint at most once a day', async () => {
    const subscription = fakeSubscription()
    const push = createFakePush({ state: 'granted', subscription })
    const backend = createFakeBackend()
    record('u1', subscription.endpoint, new Date(NOW.getTime() - 23 * HOURS))
    expect(await syncPushSubscription(push, backend, 'u1', NOW)).toBe('unchanged')
    expect(backend.savePushSubscription).not.toHaveBeenCalled()

    record('u1', subscription.endpoint, new Date(NOW.getTime() - 24 * HOURS))
    expect(await syncPushSubscription(push, backend, 'u1', NOW)).toBe('saved')
    expect(backend.savePushSubscription).toHaveBeenCalledTimes(1)
    expect(backend.deletePushSubscription).not.toHaveBeenCalled()
    expect(push.createSubscription).not.toHaveBeenCalled()
  })

  it('replaces the row when the endpoint changed', async () => {
    const subscription = fakeSubscription('https://push.test/new')
    const push = createFakePush({ state: 'granted', subscription })
    const backend = createFakeBackend()
    record('u1', 'https://push.test/old')
    expect(await syncPushSubscription(push, backend, 'u1', NOW)).toBe('saved')
    expect(backend.deletePushSubscription).toHaveBeenCalledWith('https://push.test/old')
    expect(backend.savePushSubscription).toHaveBeenCalledWith(subscription)
  })

  it("replaces another account's subscription left on the device", async () => {
    const left = fakeSubscription('https://push.test/ada')
    const push = createFakePush({ state: 'granted', subscription: left })
    const backend = createFakeBackend()
    record('ada', left.endpoint)
    expect(await syncPushSubscription(push, backend, 'ben', NOW)).toBe('saved')
    expect(push.removeSubscription).toHaveBeenCalledTimes(1)
    expect(push.createSubscription).toHaveBeenCalledTimes(1)
    expect(push.subscription?.endpoint).not.toBe(left.endpoint)
    // Never deletes the other account's row (it can't), never saves its endpoint for Ben.
    expect(backend.deletePushSubscription).not.toHaveBeenCalled()
    expect(backend.savePushSubscription).toHaveBeenCalledWith(push.subscription)
    expect(storedRecord()?.userId).toBe('ben')
  })

  it('re-subscribes once when the endpoint is saved for another account', async () => {
    const push = createFakePush({ state: 'granted', subscription: fakeSubscription() })
    const backend = createFakeBackend()
    vi.mocked(backend.savePushSubscription).mockResolvedValueOnce('taken')
    expect(await syncPushSubscription(push, backend, 'u1', NOW)).toBe('saved')
    expect(push.removeSubscription).toHaveBeenCalledTimes(1)
    expect(push.createSubscription).toHaveBeenCalledTimes(1)
    expect(backend.savePushSubscription).toHaveBeenCalledTimes(2)

    resetPushMemory()
    localStorage.clear()
    vi.mocked(backend.savePushSubscription).mockResolvedValue('taken')
    await expect(syncPushSubscription(push, backend, 'u1', NOW)).rejects.toThrow()
    expect(storedRecord()).toBeNull()
  })

  it('joins a run already in flight', async () => {
    const push = createFakePush({ state: 'granted' })
    const backend = createFakeBackend()
    const [a, b] = await Promise.all([
      syncPushSubscription(push, backend, 'u1', NOW),
      syncPushSubscription(push, backend, 'u1', NOW),
    ])
    expect(a).toBe('saved')
    expect(b).toBe('saved')
    expect(push.createSubscription).toHaveBeenCalledTimes(1)
  })
})

describe('clearPushForSignOut (Story 6.1)', () => {
  it('unsubscribes first, then deletes the row, and forgets the record', async () => {
    const subscription = fakeSubscription()
    const push = createFakePush({ state: 'granted', subscription })
    const backend = createFakeBackend()
    record('u1', subscription.endpoint)
    await clearPushForSignOut(push, backend)
    expect(backend.deletePushSubscription).toHaveBeenCalledTimes(1)
    expect(backend.deletePushSubscription).toHaveBeenCalledWith(subscription.endpoint)
    expect(push.removeSubscription).toHaveBeenCalledTimes(1)
    expect(vi.mocked(push.removeSubscription).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(backend.deletePushSubscription).mock.invocationCallOrder[0] ?? 0,
    )
    expect(storedRecord()).toBeNull()
  })

  it('also deletes the last saved endpoint when the browser already dropped it', async () => {
    const push = createFakePush({ state: 'granted' })
    const backend = createFakeBackend()
    record('u1', 'https://push.test/dropped')
    await clearPushForSignOut(push, backend)
    expect(backend.deletePushSubscription).toHaveBeenCalledWith('https://push.test/dropped')
    expect(storedRecord()).toBeNull()
  })

  it('a sync still running at sign-out never writes its record back', async () => {
    const push = createFakePush({ state: 'granted' })
    const backend = createFakeBackend()
    let release: (value: 'saved') => void = () => {}
    vi.mocked(backend.savePushSubscription).mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve
      }),
    )
    const sync = syncPushSubscription(push, backend, 'u1', NOW)
    await vi.waitFor(() => expect(backend.savePushSubscription).toHaveBeenCalled())
    const cleared = clearPushForSignOut(push, backend)
    release('saved')
    await sync
    await cleared
    expect(storedRecord()).toBeNull()
  })

  it('still unsubscribes when the row cannot be deleted (offline)', async () => {
    const push = createFakePush({ state: 'granted', subscription: fakeSubscription() })
    const backend = createFakeBackend()
    vi.mocked(backend.deletePushSubscription).mockRejectedValueOnce(new Error('offline'))
    await clearPushForSignOut(push, backend)
    expect(push.removeSubscription).toHaveBeenCalledTimes(1)
  })

  it('gives up after the time cap', async () => {
    vi.useFakeTimers()
    try {
      const push = createFakePush({ state: 'granted', subscription: fakeSubscription() })
      const backend = createFakeBackend()
      vi.mocked(backend.deletePushSubscription).mockReturnValueOnce(new Promise(() => {}))
      let done = false
      const cleared = clearPushForSignOut(push, backend, 3000).then(() => {
        done = true
      })
      await vi.advanceTimersByTimeAsync(2999)
      expect(done).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      await cleared
      expect(done).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('push operations across a session end (Story 6.1, post-triage)', () => {
  it('no sync starts while Sign out is cleaning up', async () => {
    const push = createFakePush({ state: 'granted', subscription: fakeSubscription() })
    const backend = createFakeBackend()
    const cleared = clearPushForSignOut(push, backend)
    expect(await syncPushSubscription(push, backend, 'u1', NOW)).toBe('skipped')
    await cleared
    finishPushSignOut()
    expect(push.subscription).toBeNull()
    expect(backend.savePushSubscription).not.toHaveBeenCalled()
  })

  it('a session end waits for a running sync, then drops what it made', async () => {
    const push = createFakePush({ state: 'granted' })
    const backend = createFakeBackend()
    let release: () => void = () => {}
    const create = vi.mocked(push.createSubscription).getMockImplementation()
    vi.mocked(push.createSubscription).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(create!())
        }),
    )
    const sync = syncPushSubscription(push, backend, 'u1', NOW)
    await vi.waitFor(() => expect(push.createSubscription).toHaveBeenCalled())
    dropPushOnSessionEnd(push)
    release()
    expect(await sync).toBe('skipped')
    await vi.waitFor(() => expect(push.subscription).toBeNull())
    expect(backend.savePushSubscription).not.toHaveBeenCalled()
    expect(storedRecord()).toBeNull()
  })

  it('Sign out drops the subscription at once, not behind a stuck sync', async () => {
    const push = createFakePush({ state: 'granted', subscription: fakeSubscription() })
    const backend = createFakeBackend()
    vi.mocked(backend.savePushSubscription).mockReturnValueOnce(new Promise(() => {}))
    void syncPushSubscription(push, backend, 'ada', NOW)
    await vi.waitFor(() => expect(backend.savePushSubscription).toHaveBeenCalled())
    await clearPushForSignOut(push, backend, 50)
    finishPushSignOut()
    expect(push.removeSubscription).toHaveBeenCalled()
    expect(push.subscription).toBeNull()
  })

  it("a clean-up that outlived its cap never touches the next account's subscription or record", async () => {
    const adaSub = fakeSubscription()
    const push = createFakePush({ state: 'granted', subscription: adaSub })
    const backend = createFakeBackend()
    let release: (value: 'saved') => void = () => {}
    vi.mocked(backend.savePushSubscription).mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve
      }),
    )
    const syncA = syncPushSubscription(push, backend, 'ada', NOW)
    await vi.waitFor(() => expect(backend.savePushSubscription).toHaveBeenCalled())
    await clearPushForSignOut(push, backend, 10)
    finishPushSignOut()
    dropPushOnSessionEnd(push)
    const syncB = syncPushSubscription(push, backend, 'ben', NOW)
    release('saved')
    expect(await syncA).toBe('skipped')
    expect(await syncB).toBe('saved')
    expect(storedRecord()?.userId).toBe('ben')
    expect(push.subscription).not.toBeNull()
    // Only Ada's endpoint was deleted, while her session could; nothing of Ben's.
    expect(backend.deletePushSubscription).toHaveBeenCalledTimes(1)
    expect(backend.deletePushSubscription).toHaveBeenCalledWith(adaSub.endpoint)
  })
})

describe('dropPushOnSessionEnd (Story 6.1)', () => {
  it("drops the browser subscription; the next account's sync waits for it, then subscribes fresh", async () => {
    const left = fakeSubscription('https://push.test/ada')
    const push = createFakePush({ state: 'granted', subscription: left })
    const backend = createFakeBackend()
    record('ada', left.endpoint)
    dropPushOnSessionEnd(push)
    expect(await syncPushSubscription(push, backend, 'ben', NOW)).toBe('saved')
    expect(push.subscription?.endpoint).not.toBe(left.endpoint)
    expect(backend.savePushSubscription).toHaveBeenCalledTimes(1)
    expect(backend.savePushSubscription).not.toHaveBeenCalledWith(left)
    expect(storedRecord()?.userId).toBe('ben')
  })
})

describe('useAuthActions().signOut (Story 6.1)', () => {
  it('drops the push subscription and its row before the session ends', async () => {
    const subscription = fakeSubscription()
    const push = createFakePush({ state: 'granted', subscription })
    const backend = createFakeBackend(TEST_USER)
    const { result } = renderHook(() => useAuthActions(), {
      wrapper: ({ children }) =>
        withBackend(backend, children, undefined, undefined, undefined, undefined, push),
    })
    await act(() => result.current.signOut())
    expect(backend.deletePushSubscription).toHaveBeenCalledWith(subscription.endpoint)
    expect(push.removeSubscription).toHaveBeenCalled()
    const deleted = vi.mocked(backend.deletePushSubscription).mock.invocationCallOrder[0] ?? 0
    const signedOut = vi.mocked(backend.signOut).mock.invocationCallOrder[0] ?? 0
    expect(deleted).toBeLessThan(signedOut)
  })
})

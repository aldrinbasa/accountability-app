import { renderHook, waitFor } from '@testing-library/react'
import { resetPushMemory } from '@/data/push'
import { usePushSubscriptionSync } from '@/data/push-session'
import { createFakeBackend, withBackend } from '@/test/fake-backend'
import { createFakePush } from '@/test/fake-push'

beforeEach(() => resetPushMemory())

describe('usePushSubscriptionSync (Story 6.1)', () => {
  it('on app open while signed in and granted, re-creates a missing subscription and saves it', async () => {
    const push = createFakePush({ state: 'granted' })
    const backend = createFakeBackend()
    renderHook(() => usePushSubscriptionSync(), {
      wrapper: ({ children }) =>
        withBackend(backend, children, undefined, undefined, undefined, undefined, push),
    })
    await waitFor(() => expect(backend.savePushSubscription).toHaveBeenCalledTimes(1))
    expect(push.createSubscription).toHaveBeenCalledTimes(1)
  })

  it('runs again when push turns granted (allowed in system settings)', async () => {
    const push = createFakePush({ state: 'denied' })
    const backend = createFakeBackend()
    renderHook(() => usePushSubscriptionSync(), {
      wrapper: ({ children }) =>
        withBackend(backend, children, undefined, undefined, undefined, undefined, push),
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(backend.savePushSubscription).not.toHaveBeenCalled()
    push.setState('granted')
    await waitFor(() => expect(backend.savePushSubscription).toHaveBeenCalledTimes(1))
  })

  it('does nothing while signed out', async () => {
    const push = createFakePush({ state: 'granted' })
    const backend = createFakeBackend(null)
    renderHook(() => usePushSubscriptionSync(), {
      wrapper: ({ children }) =>
        withBackend(backend, children, undefined, undefined, undefined, undefined, push),
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(push.createSubscription).not.toHaveBeenCalled()
  })
})

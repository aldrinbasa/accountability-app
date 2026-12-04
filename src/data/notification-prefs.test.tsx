import type { ReactNode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { BackendError } from '@/domain/error-codes'
import { DEFAULT_NOTIFICATION_PREFS, type NotificationPrefs } from '@/domain/notification-prefs'
import {
  myNotificationPrefsKey,
  resetNotificationPrefFlips,
  useSetNotificationPref,
} from '@/data/notification-prefs'
import { createFakeBackend, createTestQueryClient, withBackend } from '@/test/fake-backend'

function setup() {
  const backend = createFakeBackend()
  const queryClient = createTestQueryClient()
  queryClient.setQueryData(myNotificationPrefsKey(), DEFAULT_NOTIFICATION_PREFS)
  const wrapper = ({ children }: { children: ReactNode }) =>
    withBackend(backend, children, undefined, queryClient)
  const { result } = renderHook(() => useSetNotificationPref(), { wrapper })
  const cached = () => queryClient.getQueryData<NotificationPrefs>(myNotificationPrefsKey())
  const save = vi.mocked(backend.setNotificationPref)
  const real = save.getMockImplementation()!
  return { backend, queryClient, result, cached, save, real }
}

/** A promise the test settles by hand. */
function held() {
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  return { gate, release }
}

describe('useSetNotificationPref (Story 6.8)', () => {
  it.each([
    ['fails', true],
    ['succeeds with false', false],
  ])(
    'X off then on while the first save is held: the first save %s and the cache keeps on',
    async (_case, fail) => {
      const { result, cached, save, real } = setup()
      const first = held()
      save.mockImplementationOnce(async (type, enabled) => {
        await first.gate
        if (fail) throw new BackendError('unknown')
        return real(type, enabled)
      })

      let firstSave: Promise<unknown> = Promise.resolve()
      act(() => {
        firstSave = result.current.mutateAsync({ type: 'nudge', enabled: false }).catch(() => {})
      })
      await waitFor(() => expect(cached()?.nudge).toBe(false))
      let secondSave: Promise<unknown> = Promise.resolve()
      act(() => {
        secondSave = result.current.mutateAsync({ type: 'nudge', enabled: true })
      })
      await waitFor(() => expect(cached()?.nudge).toBe(true))
      // The second save waits for the first (one mutation scope).
      expect(save).toHaveBeenCalledTimes(1)

      await act(async () => {
        first.release()
        await firstSave
      })
      expect(cached()?.nudge).toBe(true)

      await act(async () => {
        await secondSave
      })
      // Saves run one after another: the newer value reached the server last.
      expect(save.mock.calls.map((call) => call[1])).toEqual([false, true])
      await waitFor(() => expect(cached()?.nudge).toBe(true))
    },
  )

  it('a failing save of type Y leaves a flip of type X made meanwhile', async () => {
    const { result, cached, save } = setup()
    const first = held()
    save.mockImplementationOnce(async () => {
      await first.gate
      throw new BackendError('unknown')
    })

    let failing: Promise<unknown> = Promise.resolve()
    act(() => {
      failing = result.current.mutateAsync({ type: 'vote_results', enabled: false }).catch(() => {})
    })
    await waitFor(() => expect(cached()?.vote_results).toBe(false))
    let other: Promise<unknown> = Promise.resolve()
    act(() => {
      other = result.current.mutateAsync({ type: 'overtaken', enabled: false })
    })
    await waitFor(() => expect(cached()?.overtaken).toBe(false))

    await act(async () => {
      first.release()
      await failing
    })
    expect(cached()).toMatchObject({ vote_results: true, overtaken: false })

    await act(async () => {
      await other
    })
    await waitFor(() => expect(cached()).toMatchObject({ vote_results: true, overtaken: false }))
  })

  it('off, on, off while the first save is held: the first save fails and the cache keeps off', async () => {
    const { result, cached, save, real } = setup()
    const first = held()
    save.mockImplementationOnce(async () => {
      await first.gate
      throw new BackendError('unknown')
    })
    const saves: Promise<unknown>[] = []
    for (const enabled of [false, true, false]) {
      act(() => {
        saves.push(result.current.mutateAsync({ type: 'nudge', enabled }).catch(() => {}))
      })
      await waitFor(() => expect(cached()?.nudge).toBe(enabled))
    }
    save.mockImplementation(real)
    await act(async () => {
      first.release()
      await Promise.all(saves)
    })
    expect(cached()?.nudge).toBe(false)
    expect(save.mock.calls.map((call) => call[1])).toEqual([false, true, false])
  })

  it('off then on while the first save is held, both fail: the cache shows the server value', async () => {
    const { result, cached, save } = setup()
    const first = held()
    save.mockImplementationOnce(async () => {
      await first.gate
      throw new BackendError('unknown')
    })
    save.mockImplementationOnce(async () => {
      throw new BackendError('unknown')
    })
    const saves: Promise<unknown>[] = []
    for (const enabled of [false, true]) {
      act(() => {
        saves.push(result.current.mutateAsync({ type: 'nudge', enabled }).catch(() => {}))
      })
      await waitFor(() => expect(cached()?.nudge).toBe(enabled))
    }
    await act(async () => {
      first.release()
      await Promise.all(saves)
    })
    expect(cached()?.nudge).toBe(true)
  })

  it('a save still running when the session ends writes nothing into the next cache', async () => {
    const { queryClient, result, cached, save } = setup()
    const first = held()
    save.mockImplementationOnce(async () => {
      await first.gate
      return false
    })
    let saving: Promise<unknown> = Promise.resolve()
    act(() => {
      saving = result.current.mutateAsync({ type: 'nudge', enabled: false })
    })
    await waitFor(() => expect(cached()?.nudge).toBe(false))
    // Sign-out: the cache is cleared and the next account's prefs load (all on).
    queryClient.clear()
    resetNotificationPrefFlips(queryClient)
    queryClient.setQueryData(myNotificationPrefsKey(), DEFAULT_NOTIFICATION_PREFS)
    await act(async () => {
      first.release()
      await saving
    })
    expect(cached()?.nudge).toBe(true)
  })
})

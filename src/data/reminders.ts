import { useMemo } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { MyReminder } from '@/domain/reminders'
import type { BackendPort } from '@/ports/backend-port'
import { useBackendContext } from '@/data/backend-context-value'
import { retryOnline } from '@/data/query-client'

/**
 * `['reminders', 'me']`: every reminder of the member (AD-12 user data, across groups). Plan writes
 * and `set_reminders` refresh it.
 */
export function myRemindersKey() {
  return ['reminders', 'me'] as const
}

export interface RemindersRepository {
  list(): Promise<MyReminder[]>
  set(commitmentId: string, times: readonly string[]): Promise<void>
}

/** Reminder reads and the one write over `BackendPort` (AD-2). */
export function createRemindersRepository(backend: BackendPort): RemindersRepository {
  return {
    list: () => backend.listMyReminders(),
    set: (commitmentId, times) => backend.setReminders(commitmentId, times),
  }
}

function useRemindersRepository(hook: string): RemindersRepository {
  const { backend } = useBackendContext(hook)
  return useMemo(() => createRemindersRepository(backend), [backend])
}

/**
 * The member's reminders (`get_my_reminders`) under `['reminders', 'me']`: My reminders, the times
 * on My plan rows and the Plan sheet's Reminders field read the same list. Retries once.
 */
export function useMyReminders() {
  const repository = useRemindersRepository('useMyReminders')
  return useQuery({
    queryKey: myRemindersKey(),
    queryFn: () => repository.list(),
    retry: retryOnline(1),
    retryDelay: 500,
  })
}

/**
 * `set_reminders`: replaces one habit's or task's times. Refreshes `['reminders', 'me']` after
 * every answer (a refusal can mean the habit ended meanwhile). Needs the network: nothing is queued.
 */
export function useSetReminders() {
  const repository = useRemindersRepository('useSetReminders')
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ commitmentId, times }: { commitmentId: string; times: readonly string[] }) =>
      repository.set(commitmentId, times),
    onSettled: () => queryClient.invalidateQueries({ queryKey: myRemindersKey() }),
  })
}

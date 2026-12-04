import { describe, expect, it } from 'vitest'
import type { AppNotification } from '@/domain/notifications'
import { createNotificationsRepository } from '@/data/notifications'
import { createFakeBackend } from '@/test/fake-backend'

const NOW = new Date('2026-12-04T12:00:00.000Z')

function row(index: number, daysAgo = 0): AppNotification {
  const at = new Date(NOW.getTime() - daysAgo * 86_400_000 - index * 60_000).toISOString()
  return {
    id: `n-${String(index).padStart(3, '0')}`,
    groupId: 'group-1',
    type: 'nudge',
    targetKind: null,
    targetId: null,
    weekStart: null,
    params: { group_name: 'Gym Rats', activity_name: 'Study' },
    readAt: index % 2 === 0 ? null : NOW.toISOString(),
    createdAt: at,
  }
}

describe('notifications repository (Story 6.2)', () => {
  it('pages 50 at a time, newest first, then stops', async () => {
    const backend = createFakeBackend(undefined, {
      notifications: Array.from({ length: 60 }, (_, index) => row(index)),
    })
    const repository = createNotificationsRepository(backend)
    const first = await repository.page(null, NOW)
    expect(first.items).toHaveLength(50)
    expect(first.items[0]?.id).toBe('n-000')
    expect(first.nextCursor).toEqual({ createdAt: first.items[49]?.createdAt, id: 'n-049' })
    const second = await repository.page(first.nextCursor, NOW)
    expect(second.items.map((item) => item.id)).toEqual(
      Array.from({ length: 10 }, (_, index) => `n-0${50 + index}`),
    )
    expect(second.nextCursor).toBeNull()
  })

  it('reads and counts only the last 30 days', async () => {
    const backend = createFakeBackend(undefined, {
      notifications: [row(0), row(2, 29), row(4, 31)],
    })
    const repository = createNotificationsRepository(backend)
    expect((await repository.page(null, NOW)).items.map((item) => item.id)).toEqual([
      'n-000',
      'n-002',
    ])
    await expect(repository.unreadCount(NOW)).resolves.toBe(2)
  })
})

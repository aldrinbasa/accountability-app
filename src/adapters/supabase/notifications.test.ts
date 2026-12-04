import type { BackendErrorCode } from '@/domain/error-codes'
import { notificationAdapter as adapter } from '@/adapters/supabase/notifications'

const query = vi.hoisted(() => {
  const q: Record<string, ReturnType<typeof vi.fn>> & { result: unknown } = {
    result: null,
  } as never
  for (const name of ['select', 'gte', 'order', 'limit', 'or', 'is']) {
    q[name] = vi.fn(() => q)
  }
  // Awaiting the builder resolves with the prepared result.
  ;(q as unknown as { then: unknown }).then = (resolve: (value: unknown) => void) =>
    resolve(q.result)
  return q
})
const from = vi.hoisted(() => vi.fn(() => query))
const rpc = vi.hoisted(() => vi.fn())

vi.mock('@/adapters/supabase/client', () => ({
  supabase: { from, rpc },
  supabaseUrl: 'https://proj.supabase.co',
}))

const ROW = {
  id: 'n-1',
  group_id: 'g-1',
  type: 'nudge',
  target_kind: null,
  target_id: null,
  week_start: null,
  params: { group_name: 'Crew', activity_name: 'Study' },
  read_at: null,
  created_at: '2026-12-04T11:00:00.123456+00:00',
}

async function codeOf(promise: Promise<unknown>): Promise<BackendErrorCode> {
  try {
    await promise
  } catch (error) {
    return (error as { code: BackendErrorCode }).code
  }
  throw new Error('expected a rejection')
}

describe('notifications adapter (Story 6.2)', () => {
  beforeEach(() => {
    from.mockClear()
    rpc.mockReset()
    for (const name of ['select', 'gte', 'order', 'limit', 'or', 'is']) query[name]?.mockClear()
  })

  it('lists own rows since the cut-off, newest first, mapped to the domain', async () => {
    query.result = {
      data: [ROW, { ...ROW, id: 'n-0', params: ['junk'] }],
      error: null,
      status: 200,
    }
    const rows = await adapter.listNotifications({ since: '2026-11-04T00:00:00.000Z', limit: 50 })
    expect(from).toHaveBeenLastCalledWith('notifications')
    expect(query.gte).toHaveBeenCalledWith('created_at', '2026-11-04T00:00:00.000Z')
    expect(query.order).toHaveBeenNthCalledWith(1, 'created_at', { ascending: false })
    expect(query.order).toHaveBeenNthCalledWith(2, 'id', { ascending: false })
    expect(query.limit).toHaveBeenCalledWith(50)
    expect(query.or).not.toHaveBeenCalled()
    expect(rows[0]).toEqual({
      id: 'n-1',
      groupId: 'g-1',
      type: 'nudge',
      targetKind: null,
      targetId: null,
      weekStart: null,
      params: { group_name: 'Crew', activity_name: 'Study' },
      readAt: null,
      createdAt: '2026-12-04T11:00:00.123456+00:00',
    })
    // A non-object snapshot never reaches the copy table.
    expect(rows[1]?.params).toEqual({})
  })

  it('pages strictly older than the cursor, values quoted', async () => {
    query.result = { data: [], error: null, status: 200 }
    await adapter.listNotifications({
      since: 's',
      limit: 50,
      before: { createdAt: '2026-12-04T11:00:00+00:00', id: 'n-1' },
    })
    expect(query.or).toHaveBeenCalledWith(
      'created_at.lt."2026-12-04T11:00:00+00:00",and(created_at.eq."2026-12-04T11:00:00+00:00",id.lt."n-1")',
    )
  })

  it('counts unread rows since the cut-off', async () => {
    query.result = { count: 3, error: null, status: 200 }
    await expect(adapter.countUnreadNotifications('s')).resolves.toBe(3)
    expect(query.select).toHaveBeenLastCalledWith('id', { count: 'exact', head: true })
    expect(query.is).toHaveBeenCalledWith('read_at', null)
  })

  it('maps read failures to backend errors', async () => {
    query.result = { data: null, error: { message: 'Failed to fetch', code: '' }, status: 0 }
    expect(await codeOf(adapter.listNotifications({ since: 's', limit: 50 }))).toBe('network')
  })

  it('marks a row read through the RPC; not_found passes through', async () => {
    rpc.mockResolvedValueOnce({ data: '2026-12-04T11:05:00+00:00', error: null, status: 200 })
    await expect(adapter.markNotificationRead('n-1')).resolves.toBe('2026-12-04T11:05:00+00:00')
    expect(rpc).toHaveBeenLastCalledWith('mark_notification_read', { p_id: 'n-1' })
    rpc.mockResolvedValueOnce({
      data: null,
      error: { message: 'not_found', code: 'P0001', details: '', hint: '' },
      status: 400,
    })
    expect(await codeOf(adapter.markNotificationRead('n-x'))).toBe('not_found')
  })
})

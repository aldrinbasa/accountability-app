import type { BackendErrorCode } from '@/domain/error-codes'
import { pushSubscriptionAdapter as adapter } from '@/adapters/supabase/push-subscriptions'

const table = vi.hoisted(() => ({
  upsert: vi.fn(),
  delete: vi.fn(),
  eq: vi.fn(),
}))
const from = vi.hoisted(() => vi.fn(() => table))

vi.mock('@/adapters/supabase/client', () => ({
  supabase: { from },
  supabaseUrl: 'https://proj.supabase.co',
}))

function pgError(code: string, message: string) {
  return { message, details: '', hint: '', code, name: 'PostgrestError' }
}

const SUBSCRIPTION = {
  endpoint: 'https://push.test/e1',
  p256dh: 'p',
  auth: 'a',
  userAgent: 'agent',
}

async function codeOf(promise: Promise<unknown>): Promise<BackendErrorCode> {
  try {
    await promise
  } catch (error) {
    return (error as { code: BackendErrorCode }).code
  }
  throw new Error('expected a rejection')
}

describe('push_subscriptions (Story 6.1)', () => {
  beforeEach(() => {
    from.mockClear()
    table.upsert.mockReset()
    table.delete.mockReset().mockReturnValue(table)
    table.eq.mockReset()
  })

  it('upserts only the endpoint, keys and user agent, keyed by endpoint', async () => {
    table.upsert.mockResolvedValueOnce({ error: null, status: 201 })
    await expect(adapter.savePushSubscription(SUBSCRIPTION)).resolves.toBe('saved')
    expect(from).toHaveBeenLastCalledWith('push_subscriptions')
    expect(table.upsert).toHaveBeenLastCalledWith(
      { endpoint: 'https://push.test/e1', p256dh: 'p', auth: 'a', user_agent: 'agent' },
      { onConflict: 'endpoint' },
    )
  })

  it('reports an endpoint saved for another account as taken (RLS or unique key)', async () => {
    table.upsert.mockResolvedValueOnce({
      error: pgError(
        '42501',
        'new row violates row-level security policy for table "push_subscriptions"',
      ),
      status: 403,
    })
    await expect(adapter.savePushSubscription(SUBSCRIPTION)).resolves.toBe('taken')
    table.upsert.mockResolvedValueOnce({ error: pgError('23505', 'duplicate key'), status: 409 })
    await expect(adapter.savePushSubscription(SUBSCRIPTION)).resolves.toBe('taken')
  })

  it('maps no response as network and anything else as unknown', async () => {
    table.upsert.mockResolvedValueOnce({ error: pgError('', 'Failed to fetch'), status: 0 })
    expect(await codeOf(adapter.savePushSubscription(SUBSCRIPTION))).toBe('network')
    table.upsert.mockResolvedValueOnce({
      error: pgError('42501', 'permission denied for table push_subscriptions'),
      status: 401,
    })
    expect(await codeOf(adapter.savePushSubscription(SUBSCRIPTION))).toBe('unknown')
  })

  it("deletes the caller's row by endpoint", async () => {
    table.eq.mockResolvedValueOnce({ error: null, status: 204 })
    await adapter.deletePushSubscription('https://push.test/e1')
    expect(table.delete).toHaveBeenCalled()
    expect(table.eq).toHaveBeenLastCalledWith('endpoint', 'https://push.test/e1')
    table.eq.mockResolvedValueOnce({ error: pgError('', 'Failed to fetch'), status: 0 })
    expect(await codeOf(adapter.deletePushSubscription('https://push.test/e1'))).toBe('network')
  })
})

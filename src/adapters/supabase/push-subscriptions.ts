import type { PostgrestError } from '@supabase/supabase-js'
import type { BackendPort } from '@/ports/backend-port'
import { supabase } from '@/adapters/supabase/client'
import { toBackendError } from '@/adapters/supabase/rpc-error'

/**
 * This device's push subscription row (Story 6.1): the one direct client write besides the profile
 * fields (AD-2). RLS keeps every row to its owner; the database stamps `user_id`, `last_seen_at` and
 * `updated_at` itself, so the client sends only the endpoint, keys and user agent.
 */

/**
 * The endpoint is saved for another account: a plain insert hits the unique key (23505), an upsert
 * hits a row RLS hides from this user ("row-level security", 42501).
 */
export function isTakenEndpoint(error: PostgrestError): boolean {
  return error.code === '23505' || /row-level security/i.test(error.message)
}

export const pushSubscriptionAdapter: Pick<
  BackendPort,
  'savePushSubscription' | 'deletePushSubscription'
> = {
  async savePushSubscription(subscription) {
    const { error, status } = await supabase.from('push_subscriptions').upsert(
      {
        endpoint: subscription.endpoint,
        p256dh: subscription.p256dh,
        auth: subscription.auth,
        user_agent: subscription.userAgent,
      },
      { onConflict: 'endpoint' },
    )
    if (!error) return 'saved'
    if (status !== 0 && isTakenEndpoint(error)) return 'taken'
    throw toBackendError(error, status)
  },

  async deletePushSubscription(endpoint) {
    const { error, status } = await supabase
      .from('push_subscriptions')
      .delete()
      .eq('endpoint', endpoint)
    if (error) throw toBackendError(error, status)
  },
}

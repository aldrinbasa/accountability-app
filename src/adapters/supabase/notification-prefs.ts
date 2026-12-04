import { prefsFromRows } from '@/domain/notification-prefs'
import type { BackendPort } from '@/ports/backend-port'
import { supabase } from '@/adapters/supabase/client'
import { toBackendError } from '@/adapters/supabase/rpc-error'

/**
 * Notification prefs (Story 6.8): owner-only reads of `notification_prefs` under RLS and the one
 * write, `set_notification_pref`. Clients never write the table directly. Spread into
 * `supabaseBackendAdapter`.
 */
export const notificationPrefsAdapter: Pick<
  BackendPort,
  'getNotificationPrefs' | 'setNotificationPref'
> = {
  async getNotificationPrefs() {
    const { data, error, status } = await supabase
      .from('notification_prefs')
      .select('type, enabled')
    if (error) throw toBackendError(error, status)
    return prefsFromRows(data ?? [])
  },

  async setNotificationPref(type, enabled) {
    const { data, error, status } = await supabase.rpc('set_notification_pref', {
      p_type: type,
      p_enabled: enabled,
    })
    if (error) throw toBackendError(error, status)
    return typeof data === 'boolean' ? data : enabled
  },
}

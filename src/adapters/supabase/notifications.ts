import { BackendError } from '@/domain/error-codes'
import type { AppNotification } from '@/domain/notifications'
import type { BackendPort } from '@/ports/backend-port'
import { supabase } from '@/adapters/supabase/client'
import type { Tables } from '@/adapters/supabase/database.types'
import { toBackendError } from '@/adapters/supabase/rpc-error'

/**
 * The signed-in user's notifications (Story 6.2): owner-only reads under RLS (rows from groups they
 * left included) and the one write, `mark_notification_read`. Clients never insert, update or delete
 * rows; producers queue them in the database. Spread into `supabaseBackendAdapter`.
 */

const COLUMNS =
  'id, group_id, type, target_kind, target_id, week_start, params, read_at, created_at'

type NotificationRow = Pick<
  Tables<'notifications'>,
  | 'id'
  | 'group_id'
  | 'type'
  | 'target_kind'
  | 'target_id'
  | 'week_start'
  | 'params'
  | 'read_at'
  | 'created_at'
>

export function toAppNotification(row: NotificationRow): AppNotification {
  const params =
    row.params !== null && typeof row.params === 'object' && !Array.isArray(row.params)
      ? (row.params as Record<string, unknown>)
      : {}
  return {
    id: row.id,
    groupId: row.group_id,
    type: row.type,
    targetKind: row.target_kind,
    targetId: row.target_id,
    weekStart: row.week_start,
    params,
    readAt: row.read_at,
    createdAt: row.created_at,
  }
}

/** A PostgREST filter value in double quotes (timestamps carry `:` and `+`). */
function quoted(value: string): string {
  return `"${value.replace(/["\\]/g, '')}"`
}

export const notificationAdapter: Pick<
  BackendPort,
  'listNotifications' | 'countUnreadNotifications' | 'markNotificationRead'
> = {
  async listNotifications({ since, limit, before }) {
    let query = supabase
      .from('notifications')
      .select(COLUMNS)
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(limit)
    if (before) {
      const at = quoted(before.createdAt)
      query = query.or(`created_at.lt.${at},and(created_at.eq.${at},id.lt.${quoted(before.id)})`)
    }
    const { data, error, status } = await query
    if (error) throw toBackendError(error, status)
    return (data ?? []).map(toAppNotification)
  },

  async countUnreadNotifications(since) {
    const { count, error, status } = await supabase
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .is('read_at', null)
      .gte('created_at', since)
    if (error) throw toBackendError(error, status)
    return count ?? 0
  },

  async markNotificationRead(id) {
    const { data, error, status } = await supabase.rpc('mark_notification_read', { p_id: id })
    if (error) throw toBackendError(error, status)
    if (typeof data !== 'string') {
      throw new BackendError('unknown', 'mark_notification_read returned no time')
    }
    return data
  },
}

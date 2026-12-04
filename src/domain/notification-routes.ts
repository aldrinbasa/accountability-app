import type { NotificationFields } from '@/domain/notifications'

/**
 * Where a notification opens (Story 6.2): built only from `type`, `target_kind`, `target_id`,
 * `week_start` and `group_id`, always with `?g={groupId}` so the app focuses that group first. The
 * service worker bundles this module too. Rows never store a URL.
 *
 * - `nudge`, `reminder`: `/today`
 * - `votes_to_cast`: `/feed/v/{voteId}` (the challenge or freeze request id)
 * - `vote_results`: `/feed/c/{checkinId}` (`target_kind` `checkin`, a challenge ruling) or
 *   `/feed/v/{voteId}` (`freeze`; `challenge` also opens its vote card)
 * - `overtaken`: `/board`
 * - `weekly_winner`: `/winner/{weekStart}`
 * Anything it cannot place opens that group's Today (or the Notifications list with no group).
 */

/** An id safe to put in a path or query as is (the database's are uuids). */
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** The list itself: where a notification with no usable group opens. */
export const NOTIFICATIONS_PATH = '/notifications'

function isSafeId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID.test(value)
}

function pathFor(fields: Omit<NotificationFields, 'params' | 'groupId'>): string {
  const { type, targetKind, targetId, weekStart } = fields
  switch (type) {
    case 'nudge':
    case 'reminder':
      return '/today'
    case 'votes_to_cast':
      return (targetKind === 'challenge' || targetKind === 'freeze') && isSafeId(targetId)
        ? `/feed/v/${targetId}`
        : '/today'
    case 'vote_results':
      if (targetKind === 'checkin' && isSafeId(targetId)) return `/feed/c/${targetId}`
      if ((targetKind === 'challenge' || targetKind === 'freeze') && isSafeId(targetId)) {
        return `/feed/v/${targetId}`
      }
      return '/today'
    case 'overtaken':
      return '/board'
    case 'weekly_winner':
      return typeof weekStart === 'string' && ISO_DATE.test(weekStart)
        ? `/winner/${weekStart}`
        : '/today'
    default:
      return '/today'
  }
}

/** The app path a notification opens, with `?g={groupId}`. */
export function notificationRoute(fields: Omit<NotificationFields, 'params'>): string {
  if (!isSafeId(fields.groupId)) return NOTIFICATIONS_PATH
  return `${pathFor(fields)}?g=${fields.groupId}`
}

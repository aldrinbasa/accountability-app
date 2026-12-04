/**
 * In-app notifications (Story 6.2, FR-35): one row per recipient and group, mirrored from every push
 * Proofy sends (and written even when push is off). Rows never carry a URL, photo or caption: the
 * text comes from `notification-copy.ts` and the route from `notification-routes.ts`, both built only
 * from these fields (the service worker bundles the same modules).
 */

export const NOTIFICATION_TYPES = [
  'nudge',
  'reminder',
  'votes_to_cast',
  'vote_results',
  'overtaken',
  'weekly_winner',
] as const

export type NotificationType = (typeof NOTIFICATION_TYPES)[number]

export function isNotificationType(value: unknown): value is NotificationType {
  return typeof value === 'string' && (NOTIFICATION_TYPES as readonly string[]).includes(value)
}

export const NOTIFICATION_TARGET_KINDS = ['challenge', 'freeze', 'checkin', 'week'] as const

export type NotificationTargetKind = (typeof NOTIFICATION_TARGET_KINDS)[number]

export function isNotificationTargetKind(value: unknown): value is NotificationTargetKind {
  return (
    typeof value === 'string' && (NOTIFICATION_TARGET_KINDS as readonly string[]).includes(value)
  )
}

/** The display snapshot a producer stored with the row (names, activity, tallies, group name). */
export type NotificationParams = Readonly<Record<string, unknown>>

/** What the copy and route tables read: the same fields a push payload carries. */
export interface NotificationFields {
  /** A type this build may not know yet (a newer server): the copy falls back. */
  type: string
  groupId: string
  targetKind: string | null
  targetId: string | null
  weekStart: string | null
  params: NotificationParams
}

/** One row of the Notifications list. */
export interface AppNotification extends NotificationFields {
  id: string
  readAt: string | null
  createdAt: string
}

/** The list loads 50 rows at a time, newest first. */
export const NOTIFICATIONS_PAGE_SIZE = 50

/** Rows older than this are pruned by the tick (step 7) and never shown or counted. */
export const NOTIFICATION_RETENTION_DAYS = 30

/** The oldest `created_at` the list and the unread count read (ISO), 30 days before `now`. */
export function notificationsSince(now: Date): string {
  return new Date(now.getTime() - NOTIFICATION_RETENTION_DAYS * 86_400_000).toISOString()
}

/** Keyset cursor: rows strictly older than this one (`created_at desc, id desc`). */
export interface NotificationCursor {
  createdAt: string
  id: string
}

export interface NotificationPage {
  items: AppNotification[]
  /** The last row's cursor when the page was full (more may follow), else null. */
  nextCursor: NotificationCursor | null
}

export const NOTIFICATIONS_COPY = {
  title: 'Notifications',
  back: 'Back',
  emptyLine: 'All quiet.',
  emptyBody: 'Votes, results and nudges show up here too.',
  unread: 'unread',
  showOlder: 'Show older',
  loadingOlder: 'Loading…',
} as const

/** The bell's accessible name: "Notifications, 3 unread", or "Notifications" with none. */
export function bellLabel(unread: number): string {
  return unread > 0 ? `${NOTIFICATIONS_COPY.title}, ${unread} unread` : NOTIFICATIONS_COPY.title
}

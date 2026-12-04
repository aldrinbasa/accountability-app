/**
 * Notification settings (Story 6.8, FR-34): the member switches each kind of notification on or off.
 * One pref per type, per account (every device and group); a type without a saved row is on.
 * Reminders have no pref: each reminder is controlled by adding or removing it.
 */

/** The switchable types, in Settings order. */
export const NOTIFICATION_PREF_TYPES = [
  'nudge',
  'votes_to_cast',
  'vote_results',
  'overtaken',
  'weekly_winner',
] as const

export type NotificationPrefType = (typeof NOTIFICATION_PREF_TYPES)[number]

export function isNotificationPrefType(value: unknown): value is NotificationPrefType {
  return typeof value === 'string' && (NOTIFICATION_PREF_TYPES as readonly string[]).includes(value)
}

/** On or off per type. */
export type NotificationPrefs = Readonly<Record<NotificationPrefType, boolean>>

/** One saved `notification_prefs` row. */
export interface NotificationPrefRow {
  type: string
  enabled: boolean
}

/** Every type on: what a member without saved rows has. */
export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  nudge: true,
  votes_to_cast: true,
  vote_results: true,
  overtaken: true,
  weekly_winner: true,
}

/** The prefs from the saved rows: a missing row means on; a type this build does not know is skipped. */
export function prefsFromRows(rows: readonly NotificationPrefRow[]): NotificationPrefs {
  const prefs: Record<NotificationPrefType, boolean> = { ...DEFAULT_NOTIFICATION_PREFS }
  for (const row of rows) {
    if (isNotificationPrefType(row.type)) prefs[row.type] = row.enabled
  }
  return prefs
}

/** The prefs with one type switched. */
export function withPref(
  prefs: NotificationPrefs,
  type: NotificationPrefType,
  enabled: boolean,
): NotificationPrefs {
  return { ...prefs, [type]: enabled }
}

export const NOTIFICATION_PREFS_COPY = {
  labels: {
    nudge: '19:00 nudge',
    votes_to_cast: 'Votes to cast',
    vote_results: 'Vote results',
    overtaken: 'Someone passed you',
    weekly_winner: 'Weekly winner',
  } satisfies Record<NotificationPrefType, string>,
  allGroups: 'Applies to all your groups.',
  pushBlocked: 'Push is blocked on this device. These still show in your notifications list.',
  offline: "Couldn't save. You're offline.",
  failed: "Couldn't save. Try again.",
  retry: 'Retry',
  loadFailed: "Couldn't load your notification settings.",
} as const

/** The toast id per type, so a newer flip of the same type replaces its toast. */
export function prefToastId(type: NotificationPrefType): string {
  return `notification-pref-${type}`
}

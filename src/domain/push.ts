import { detectPlatform } from '@/domain/install'
import { NOTIFICATION_FALLBACK_TEXT, notificationText } from '@/domain/notification-copy'
import { NOTIFICATIONS_PATH, notificationRoute } from '@/domain/notification-routes'

/**
 * Web Push on this device (Story 6.1). Exactly one of:
 * - `unsupported`: the browser has no push (no `PushManager`, `Notification` or service worker), iOS
 *   below 16.4, or this build has no VAPID public key;
 * - `needs_install`: an iPhone or iPad browser tab; push works only from the home-screen app;
 * - `default` / `granted` / `denied`: the browser's notification permission.
 */
export type PushState = 'unsupported' | 'needs_install' | 'default' | 'granted' | 'denied'

/** The browser's notification permission (what `Notification.requestPermission()` resolves to). */
export type PushPermission = 'default' | 'granted' | 'denied'

/** What `pushStateFrom` reads; the push adapter collects it from the browser. */
export interface PushSignals {
  userAgent: string
  maxTouchPoints: number
  /** Running as the installed app (`display-mode: standalone` or iOS `navigator.standalone`). */
  standalone: boolean
  hasPushManager: boolean
  hasNotification: boolean
  hasServiceWorker: boolean
  permission: PushPermission
  /** The build carries a VAPID public key (`VITE_VAPID_PUBLIC_KEY`). */
  configured: boolean
}

/** The iOS major and minor version named in the user agent (`OS 16_3 like Mac OS X`), else null. */
export function iosVersion(userAgent: string): [number, number] | null {
  const match = /OS (\d+)[._](\d+)(?:[._]\d+)? like Mac OS X/.exec(userAgent)
  if (!match) return null
  return [Number(match[1]), Number(match[2])]
}

function belowIos164(version: [number, number] | null): boolean {
  if (!version) return false
  const [major, minor] = version
  return major < 16 || (major === 16 && minor < 4)
}

/**
 * The push state from the browser's signals. iPadOS reports a Mac user agent with no iOS version,
 * so an unknown version counts as new enough. Any iOS browser tab gets `needs_install`: push works
 * only from the home-screen app (the install guide says how, also from a non-Safari browser).
 */
export function pushStateFrom(signals: PushSignals): PushState {
  if (!signals.configured) return 'unsupported'
  const ios = detectPlatform(signals.userAgent, signals.maxTouchPoints) !== 'other'
  if (ios && belowIos164(iosVersion(signals.userAgent))) return 'unsupported'
  if (ios && !signals.standalone) return 'needs_install'
  if (!signals.hasPushManager || !signals.hasNotification || !signals.hasServiceWorker) {
    return 'unsupported'
  }
  return signals.permission
}

/** One device's push subscription, as saved in `push_subscriptions`. */
export interface PushDeviceSubscription {
  endpoint: string
  /** The subscription's public key (base64url). */
  p256dh: string
  /** The subscription's auth secret (base64url). */
  auth: string
  userAgent: string | null
}

/** Which "turn notifications back on" steps fit this device. */
export type PushHelpPlatform = 'ios' | 'android-app' | 'android-browser' | 'desktop'

export function pushHelpPlatform(
  userAgent: string,
  maxTouchPoints: number,
  standalone: boolean,
): PushHelpPlatform {
  if (detectPlatform(userAgent, maxTouchPoints) !== 'other') return 'ios'
  if (/Android/i.test(userAgent)) return standalone ? 'android-app' : 'android-browser'
  return 'desktop'
}

/** The Today push-off Hint comes back at most once a week after "Not now". */
export const PUSH_HINT_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000

function elapsedAtLeast(at: string | null, now: Date, ms: number): boolean {
  if (at === null) return true
  const time = Date.parse(at)
  // Unreadable or in the future (a clock change): never hide the Hint for good.
  if (Number.isNaN(time) || time > now.getTime()) return true
  return now.getTime() - time >= ms
}

/**
 * Today's push-off Hint: when push is blocked, or still undecided after the member said "Not now"
 * to the ask; hidden for 7 days after its own "Not now".
 */
export function showPushOffHint(
  state: { push: PushState; askDeclinedAt: string | null; hintDismissedAt: string | null },
  now: Date,
): boolean {
  const off = state.push === 'denied' || (state.push === 'default' && state.askDeclinedAt !== null)
  return off && elapsedAtLeast(state.hintDismissedAt, now, PUSH_HINT_INTERVAL_MS)
}

/** The saved subscription is refreshed (`last_seen_at`) at most once a day. */
export const PUSH_SYNC_INTERVAL_MS = 24 * 60 * 60 * 1000

/** Whether a saved-at stamp is old enough (or unreadable, or in the future) to save again. */
export function pushSyncDue(savedAt: string, now: Date): boolean {
  return elapsedAtLeast(savedAt, now, PUSH_SYNC_INTERVAL_MS)
}

/** Where a notification with no usable target opens. */
export const PUSH_FALLBACK_URL = NOTIFICATIONS_PATH

/** A same-origin app path (`/today?g=…`), or null for anything else (`//host`, `https:`, junk). */
export function safeAppPath(value: unknown): string | null {
  if (typeof value !== 'string') return null
  if (!value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return null
  for (const char of value) {
    // No control characters (C0, DEL, C1): a newline would break the url.
    const code = char.charCodeAt(0)
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return null
  }
  return value
}

export interface PushNotificationContent {
  title: string
  body: string
  tag: string | null
  url: string
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

/** A notification row as a push payload (Story 6.2; the fields `push-send` sends, Story 6.3). */
function notificationPayload(object: Record<string, unknown>): PushNotificationContent | null {
  const id = text(object.notification_id)
  const type = text(object.type)
  const groupId = text(object.group_id)
  if (!id || !type || !groupId) return null
  const params =
    object.params !== null && typeof object.params === 'object' && !Array.isArray(object.params)
      ? (object.params as Record<string, unknown>)
      : {}
  const fields = {
    type,
    groupId,
    targetKind: text(object.target_kind),
    targetId: text(object.target_id),
    weekStart: text(object.week_start),
    params,
  }
  return {
    title: PUSH_COPY.fallbackTitle,
    body: notificationText(fields).line,
    tag: id,
    url: safeAppPath(notificationRoute(fields)) ?? PUSH_FALLBACK_URL,
  }
}

/**
 * What the service worker shows for a push. A notification row's payload (`notification_id`,
 * `type`, `group_id`, `target_kind`, `target_id`, `week_start`, `params`; Story 6.2) gets "Proofy"
 * and its line from the notification copy table, `tag` = the row id and the url from the route
 * table. Story 6.1's `{title, body, tag, data: {url}}` still works; anything missing or malformed
 * falls back to "Proofy" / "Something new is waiting in Proofy." and `/notifications`. A
 * notification is always shown (iOS revokes silent pushes).
 */
export function pushNotificationContent(payload: unknown): PushNotificationContent {
  const object =
    payload !== null && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
  const row = notificationPayload(object)
  if (row) return row
  const data =
    object.data !== null && typeof object.data === 'object'
      ? (object.data as Record<string, unknown>)
      : {}
  return {
    title: text(object.title) ?? PUSH_COPY.fallbackTitle,
    body: text(object.body) ?? PUSH_COPY.fallbackBody,
    tag: text(object.tag),
    url: safeAppPath(data.url) ?? PUSH_FALLBACK_URL,
  }
}

/** Parses a push's text as JSON; null for no text or invalid JSON. */
export function parsePushPayload(raw: string | null): unknown {
  if (raw === null) return null
  try {
    return JSON.parse(raw) as unknown
  } catch {
    return null
  }
}

/** The message the worker posts to an open window to route it (Story 6.1 notificationclick). */
export const PUSH_OPEN_MESSAGE = 'proofy:open'

/**
 * The message the worker posts to open windows after showing a push (Story 6.2, AD-12), so the app
 * refetches the notifications and the focused group's Today, Feed and Board.
 */
export const PUSH_RECEIVED_MESSAGE = 'proofy:pushed'

export const PUSH_COPY = {
  // Pre-permission Sticky note (UX-DR29, UX-DR125).
  askKicker: 'NOTIFICATIONS',
  askBody: 'Want a ping for your reminders, votes and results? Misses never get pushed to anyone.',
  turnOn: 'Turn on',
  turningOn: 'Turning on…',
  notNow: 'Not now',
  // Today push-off Hint (UX-DR72).
  offHint:
    "Notifications are off. No nudges, no 'you've been overtaken'. Everything still shows up here, you just have to look.",
  // Outcomes.
  turnedOn: 'Notifications are on.',
  turnOnFailed: "Couldn't turn on notifications. Try again later.",
  // Me > Settings.
  sectionHeading: 'Notifications',
  deviceRow: 'Push on this device',
  status: {
    granted: 'On',
    default: 'Off',
    denied: 'Blocked',
    needs_install: 'Needs home screen',
    unsupported: 'Not available here',
  } satisfies Record<PushState, string>,
  // Blocked-steps Sheet.
  blockedTitle: 'Turn notifications back on',
  blockedIntro:
    "Notifications are blocked for Proofy, so you won't be asked again. To turn them on:",
  blockedSteps: {
    ios: [
      'Open the Settings app.',
      'Tap Notifications, then Proofy.',
      'Turn on Allow Notifications.',
    ],
    'android-app': [
      'Touch and hold the Proofy icon, then tap App info.',
      'Tap Notifications.',
      'Turn on notifications for Proofy.',
    ],
    'android-browser': [
      'Tap the icon left of the web address.',
      'Tap Permissions, then Notifications.',
      'Choose Allow.',
    ],
    desktop: [
      'Click the icon left of the web address.',
      'Find Notifications.',
      'Choose Allow, then reload Proofy.',
    ],
  } satisfies Record<PushHelpPlatform, readonly string[]>,
  done: 'Done',
  // Service worker fallback.
  fallbackTitle: 'Proofy',
  fallbackBody: NOTIFICATION_FALLBACK_TEXT,
} as const

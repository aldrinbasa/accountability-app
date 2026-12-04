// Pure delivery rules for push-send (Story 6.3): which claimed rows are skipped, where a push may
// go, what it carries, and how a row ends from its per-device results. No I/O here.

/** A push subscription as private.claim_push_batch returns it. */
export interface PushTarget {
  id: string
  endpoint: string
  p256dh: string
  auth: string
}

/** A claimed notifications row (private.claim_push_batch). */
export interface ClaimedRow {
  id: string
  user_id: string
  group_id: string
  type: string
  target_kind: string | null
  target_id: string | null
  /** YYYY-MM-DD or null. */
  week_start: string | null
  params: Record<string, unknown>
  created_at: Date
  push_attempts: number
  is_member: boolean
  subscriptions: PushTarget[]
}

/** How one device's push went. */
export type DeviceResult = 'ok' | 'gone' | 'failed'

/** The outcome private.finish_push records. */
export type RowOutcome = 'sent' | 'skipped' | 'retry'

export type SkipReason = 'not_member' | 'stale' | 'no_device'

const HOUR_MS = 3_600_000

/** nudge and reminder matter only for an hour; everything else for a day. */
export function isShortLived(type: string): boolean {
  return type === 'nudge' || type === 'reminder'
}

/** Seconds the push service keeps trying to deliver (AC: 3600 for nudge/reminder, else 86400). */
export function ttlFor(type: string): number {
  return isShortLived(type) ? 3600 : 86400
}

export function urgencyFor(type: string): 'high' | 'normal' {
  return isShortLived(type) ? 'high' : 'normal'
}

/**
 * Push services this sender posts to: Google (Chrome, Android, Edge on Android, Samsung, Opera,
 * Brave), Apple (Safari, iOS home-screen apps), Mozilla (Firefox) and Microsoft (Edge on Windows).
 * Anything else is never contacted (the endpoint is user-supplied).
 */
export function isKnownPushEndpoint(endpoint: string): boolean {
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    return false
  }
  if (url.protocol !== 'https:' || url.port !== '' || url.username !== '' || url.password !== '') {
    return false
  }
  const host = url.hostname.toLowerCase()
  return (
    host === 'fcm.googleapis.com' ||
    host.endsWith('.push.apple.com') ||
    host.endsWith('.push.services.mozilla.com') ||
    host.endsWith('.notify.windows.com')
  )
}

/** Why a claimed row gets no push, or null when it should be sent to `targets`. */
export function skipReason(row: ClaimedRow, nowMs: number): SkipReason | null {
  if (!row.is_member) return 'not_member'
  const maxAgeMs = isShortLived(row.type) ? HOUR_MS : 24 * HOUR_MS
  if (nowMs - row.created_at.getTime() > maxAgeMs) return 'stale'
  if (knownTargets(row).length === 0) return 'no_device'
  return null
}

/** The row's subscriptions on known push services (unknown hosts are left alone). */
export function knownTargets(row: ClaimedRow): PushTarget[] {
  return row.subscriptions.filter((s) => isKnownPushEndpoint(s.endpoint))
}

/** Keys a push never carries, even if a producer slipped one into params. */
const FORBIDDEN_PARAMS = ['caption', 'photo_path', 'url', 'reason']

/** The payload's upper bound in bytes (the encrypted record must stay under 4096). */
export const MAX_PAYLOAD_BYTES = 3072

/**
 * The push payload the service worker reads (Story 6.2): exactly these seven fields. params drops
 * the forbidden keys at any depth; if the JSON is still over MAX_PAYLOAD_BYTES, params shrinks to the group name.
 */
export function buildPayload(row: ClaimedRow): string {
  const params = stripForbidden(row.params ?? {}) as Record<string, unknown>
  const payload = (p: Record<string, unknown>) =>
    JSON.stringify({
      notification_id: row.id,
      type: row.type,
      group_id: row.group_id,
      target_kind: row.target_kind,
      target_id: row.target_id,
      week_start: row.week_start,
      params: p,
    })
  const full = payload(params)
  if (byteLength(full) <= MAX_PAYLOAD_BYTES) return full
  const groupName = typeof params.group_name === 'string' ? params.group_name.slice(0, 64) : null
  return payload(groupName === null ? {} : { group_name: groupName })
}

/** Drops the forbidden keys at every depth of params. */
function stripForbidden(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripForbidden)
  if (value === null || typeof value !== 'object') return value
  const out: Record<string, unknown> = {}
  for (const [key, inner] of Object.entries(value)) {
    if (!FORBIDDEN_PARAMS.includes(key)) out[key] = stripForbidden(inner)
  }
  return out
}

export function byteLength(text: string): number {
  return new TextEncoder().encode(text).length
}

/**
 * How a sent row ends: delivered to at least one device → sent; every device gone → skipped (the
 * subscriptions are deleted, nothing is left to retry); otherwise retry.
 */
export function outcomeFrom(results: DeviceResult[]): RowOutcome {
  if (results.some((r) => r === 'ok')) return 'sent'
  if (results.length > 0 && results.every((r) => r === 'gone')) return 'skipped'
  return 'retry'
}

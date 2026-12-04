import { assert, assertEquals } from '@std/assert'
import {
  buildPayload,
  isKnownPushEndpoint,
  MAX_PAYLOAD_BYTES,
  outcomeFrom,
  skipReason,
  ttlFor,
  urgencyFor,
} from './rules.ts'
import { NOW, row } from './test_support.ts'

Deno.test('known push hosts only', () => {
  for (const ok of [
    'https://fcm.googleapis.com/fcm/send/x',
    'https://web.push.apple.com/QF3',
    'https://updates.push.services.mozilla.com/wpush/v2/x',
    'https://wns2-par02p.notify.windows.com/w/?token=x',
  ]) {
    assert(isKnownPushEndpoint(ok), ok)
  }
  for (const bad of [
    'http://fcm.googleapis.com/fcm/send/x',
    'https://fcm.googleapis.com:8443/fcm/send/x',
    'https://user:pw@fcm.googleapis.com/x',
    'https://evil.example/fcm.googleapis.com',
    'https://push.apple.com.evil.example/x',
    'https://notpush.apple.com/x',
    'https://169.254.169.254/latest',
    'not a url',
  ]) {
    assert(!isKnownPushEndpoint(bad), bad)
  }
})

Deno.test('TTL and urgency by type', () => {
  assertEquals([ttlFor('nudge'), ttlFor('reminder'), ttlFor('vote_results')], [3600, 3600, 86400])
  assertEquals([urgencyFor('nudge'), urgencyFor('weekly_winner')], ['high', 'normal'])
})

Deno.test('membership skip: a recipient who left gets nothing', () => {
  assertEquals(skipReason(row({ is_member: false }), NOW), 'not_member')
})

Deno.test('stale skip: nudge and reminder after 1 h, others after 24 h', () => {
  const ago = (ms: number) => new Date(NOW - ms)
  assertEquals(skipReason(row({ type: 'nudge', created_at: ago(61 * 60_000) }), NOW), 'stale')
  assertEquals(skipReason(row({ type: 'reminder', created_at: ago(59 * 60_000) }), NOW), null)
  assertEquals(skipReason(row({ created_at: ago(25 * 3_600_000) }), NOW), 'stale')
  assertEquals(skipReason(row({ created_at: ago(23 * 3_600_000) }), NOW), null)
})

Deno.test('no device: no subscriptions, or only unknown hosts', () => {
  assertEquals(skipReason(row({ subscriptions: [] }), NOW), 'no_device')
  const unknown = { id: 'x', endpoint: 'https://evil.example/push', p256dh: 'p', auth: 'a' }
  assertEquals(skipReason(row({ subscriptions: [unknown] }), NOW), 'no_device')
})

Deno.test('payload: exactly the seven fields, never a caption, photo, url or reason', () => {
  const payload = JSON.parse(
    buildPayload(
      row({
        params: {
          group_name: 'Hikers',
          activity_name: 'Run',
          caption: 'secret caption',
          photo_path: 'g/u/p.webp',
          url: '/evil',
          reason: 'sick',
        },
      }),
    ),
  )
  assertEquals(Object.keys(payload).sort(), [
    'group_id',
    'notification_id',
    'params',
    'target_id',
    'target_kind',
    'type',
    'week_start',
  ])
  assertEquals(payload.params, { group_name: 'Hikers', activity_name: 'Run' })
  assertEquals(payload.notification_id, '11111111-1111-4111-8111-111111111111')
  const text = JSON.stringify(payload)
  for (const word of ['caption', 'photo', 'sick', '/evil', 'user_id', '22222222']) {
    assert(!text.includes(word), word)
  }
})

Deno.test('payload: an oversized params shrinks to the group name', () => {
  const big = row({ params: { group_name: 'Hikers', left_names: Array(500).fill('Someone Long') } })
  const text = buildPayload(big)
  assert(new TextEncoder().encode(text).length <= MAX_PAYLOAD_BYTES)
  assertEquals(JSON.parse(text).params, { group_name: 'Hikers' })
})

Deno.test('outcome from device results', () => {
  assertEquals(outcomeFrom(['failed', 'ok']), 'sent')
  assertEquals(outcomeFrom(['gone', 'ok']), 'sent')
  assertEquals(outcomeFrom(['gone', 'gone']), 'skipped')
  assertEquals(outcomeFrom(['gone', 'failed']), 'retry')
  assertEquals(outcomeFrom(['failed']), 'retry')
})

Deno.test('payload: each field carries the row value (a weekly winner with its week)', () => {
  const payload = JSON.parse(
    buildPayload(
      row({
        type: 'weekly_winner',
        target_kind: 'week',
        target_id: null,
        week_start: '2027-02-22',
        params: { group_name: 'Hikers', winner_count: 1 },
      }),
    ),
  )
  assertEquals(payload, {
    notification_id: '11111111-1111-4111-8111-111111111111',
    type: 'weekly_winner',
    group_id: '33333333-3333-4333-8333-333333333333',
    target_kind: 'week',
    target_id: null,
    week_start: '2027-02-22',
    params: { group_name: 'Hikers', winner_count: 1 },
  })
  const vote = JSON.parse(buildPayload(row()))
  assertEquals(
    [vote.type, vote.target_kind, vote.target_id],
    ['votes_to_cast', 'challenge', '44444444-4444-4444-8444-444444444444'],
  )
})

Deno.test('payload: forbidden keys are dropped at any depth', () => {
  const payload = JSON.parse(
    buildPayload(
      row({
        params: {
          group_name: 'Hikers',
          nested: { caption: 'c', keep: 1, deeper: [{ reason: 'r', photo_path: 'p', ok: true }] },
        },
      }),
    ),
  )
  assertEquals(payload.params, {
    group_name: 'Hikers',
    nested: { keep: 1, deeper: [{ ok: true }] },
  })
})

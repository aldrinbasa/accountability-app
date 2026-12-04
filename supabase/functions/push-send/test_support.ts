// Shared fixtures for the push-send Deno tests.
import type { ClaimedRow } from './rules.ts'

export const NOW = Date.parse('2027-03-01T12:00:00Z')

export function row(overrides: Partial<ClaimedRow> = {}): ClaimedRow {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    user_id: '22222222-2222-4222-8222-222222222222',
    group_id: '33333333-3333-4333-8333-333333333333',
    type: 'votes_to_cast',
    target_kind: 'challenge',
    target_id: '44444444-4444-4444-8444-444444444444',
    week_start: null,
    params: {
      group_name: 'Hikers',
      challenger_name: 'Ada',
      owner_name: 'Sam',
      activity_name: 'Run',
    },
    created_at: new Date(NOW - 60_000),
    push_attempts: 0,
    is_member: true,
    subscriptions: [
      {
        id: '55555555-5555-4555-8555-555555555555',
        endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
        p256dh: 'p',
        auth: 'a',
      },
    ],
    ...overrides,
  }
}

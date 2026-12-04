import { NOTIFICATIONS_PATH, notificationRoute } from '@/domain/notification-routes'

const GROUP = '11111111-1111-4111-8111-111111111111'
const TARGET = '22222222-2222-4222-8222-222222222222'

function route(
  type: string,
  targetKind: string | null = null,
  targetId: string | null = null,
  weekStart: string | null = null,
  groupId = GROUP,
) {
  return notificationRoute({ type, groupId, targetKind, targetId, weekStart })
}

describe('notificationRoute (Story 6.2 route table)', () => {
  it('nudge and reminder open Today', () => {
    expect(route('nudge')).toBe(`/today?g=${GROUP}`)
    expect(route('reminder')).toBe(`/today?g=${GROUP}`)
  })

  it('votes to cast open the vote card (challenge or freeze id)', () => {
    expect(route('votes_to_cast', 'challenge', TARGET)).toBe(`/feed/v/${TARGET}?g=${GROUP}`)
    expect(route('votes_to_cast', 'freeze', TARGET)).toBe(`/feed/v/${TARGET}?g=${GROUP}`)
  })

  it('vote results open the check-in or the vote card', () => {
    expect(route('vote_results', 'checkin', TARGET)).toBe(`/feed/c/${TARGET}?g=${GROUP}`)
    expect(route('vote_results', 'freeze', TARGET)).toBe(`/feed/v/${TARGET}?g=${GROUP}`)
    expect(route('vote_results', 'challenge', TARGET)).toBe(`/feed/v/${TARGET}?g=${GROUP}`)
  })

  it('overtaken opens the Board, weekly winner the Winner card of week_start', () => {
    expect(route('overtaken')).toBe(`/board?g=${GROUP}`)
    expect(route('weekly_winner', 'week', null, '2026-11-30')).toBe(`/winner/2026-11-30?g=${GROUP}`)
  })

  it("falls back to the group's Today for a missing or malformed target or an unknown type", () => {
    expect(route('votes_to_cast', 'challenge', null)).toBe(`/today?g=${GROUP}`)
    expect(route('vote_results', 'checkin', '../evil')).toBe(`/today?g=${GROUP}`)
    expect(route('weekly_winner', 'week', null, 'soon')).toBe(`/today?g=${GROUP}`)
    expect(route('mystery')).toBe(`/today?g=${GROUP}`)
  })

  it('opens the Notifications list without a usable group', () => {
    expect(route('nudge', null, null, null, 'bad id?')).toBe(NOTIFICATIONS_PATH)
  })
})

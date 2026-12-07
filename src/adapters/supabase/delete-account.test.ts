import { authAdapter } from '@/adapters/supabase/auth'
import {
  supabaseBackendAdapter as adapter,
  toBoard,
  toFeedItem,
  toWinnerWeek,
} from '@/adapters/supabase/backend-adapter'
import type { Tables } from '@/adapters/supabase/database.types'

const rpc = vi.hoisted(() => vi.fn())
const signOut = vi.hoisted(() => vi.fn())

vi.mock('@/adapters/supabase/client', () => ({
  supabase: { rpc, auth: { signOut } },
  supabaseUrl: 'https://proj.supabase.co',
}))

function event(overrides: Partial<Tables<'feed_items'>>): Tables<'feed_items'> {
  return {
    group_id: 'g-1',
    item_kind: 'member_left',
    item_id: 'e-1',
    sort_at: '2026-11-20T07:12:30+00:00',
    actor_id: null,
    actor_name: null,
    actor_avatar_path: null,
    subject_id: null,
    subject_name: null,
    commitment_id: null,
    commitment_kind: null,
    activity_name: null,
    preset_key: null,
    task_name: null,
    captured_at: null,
    received_at: null,
    is_late: null,
    is_extra: null,
    caption: null,
    full_pruned_at: null,
    counted_position: null,
    target: null,
    payload: null,
    miss_count: null,
    challenge_id: null,
    challenge_status: null,
    challenge_closes_at: null,
    challenge_until: null,
    ...overrides,
  }
}

describe('account deletion (Story 7.2)', () => {
  it('deleteAccount calls delete_account; an error maps to its code', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: null, status: 204 })
    await adapter.deleteAccount()
    expect(rpc).toHaveBeenCalledWith('delete_account')
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'boom' }, status: 0 })
    await expect(adapter.deleteAccount()).rejects.toMatchObject({ code: 'network' })
  })

  it('a kept leave or handover event of a deleted account reads "Deleted member"', () => {
    expect(toFeedItem(event({}))).toMatchObject({ type: 'event', actorName: 'Deleted member' })
    expect(
      toFeedItem(event({ item_kind: 'admin_handover', subject_id: 'u-2', subject_name: 'Marco' })),
    ).toMatchObject({ actorName: 'Deleted member', subjectName: 'Marco' })
    expect(
      toFeedItem(event({ item_kind: 'member_removed', actor_id: 'u-1', actor_name: 'Jo' })),
    ).toMatchObject({ actorName: 'Jo', subjectName: 'Deleted member' })
  })

  it('a winner sticky keeps a deleted winner as "Deleted member"', () => {
    const item = toFeedItem(
      event({
        item_kind: 'weekly_winner',
        payload: {
          week_start: '2026-11-09',
          weekly_points: 80,
          winner_user_ids: [null, 'u-2'],
          winners: [
            { user_id: null, name: null },
            { user_id: 'u-2', name: 'Jo' },
          ],
        },
      }),
    )
    expect(item).toMatchObject({
      type: 'winner',
      winners: [
        { userId: 'deleted:0', name: 'Deleted member' },
        { userId: 'u-2', name: 'Jo' },
      ],
    })
  })

  it('a locked Board row without a user reads "Deleted member" with a deleted id', () => {
    const base = {
      avatar_path: null,
      sessions_done: 6,
      sessions_planned: 7,
      sessions_frozen: 0,
      waiting: false,
      miss_count: 1,
      best_streak: 0,
      plan: [],
      task_count: 0,
      lock_at: '2026-11-19T00:00:00+00:00',
      is_current_week: false,
      time_zone: 'UTC',
      locked: true,
    }
    const board = toBoard([
      { ...base, user_id: null, display_name: null, weekly_points: 80, rank: 1, is_winner: true },
      { ...base, user_id: 'u-2', display_name: 'Jo', weekly_points: 60, rank: 2, is_winner: false },
    ] as unknown as Parameters<typeof toBoard>[0])
    expect(board.rows.map((row) => [row.userId, row.displayName, row.isWinner])).toEqual([
      ['deleted:0', 'Deleted member', true],
      ['u-2', 'Jo', false],
    ])
  })

  it('the winner card keeps a deleted winner and counts their null id', () => {
    const base = {
      week_start: '2026-11-09',
      lock_at: '2026-11-19T00:00:00+00:00',
      scored: true,
      ranked: true,
      winner_user_ids: [null],
      avatar_path: null,
      badge_name: 'Weekly Winner',
      badge_line: 'Top of the week.',
    }
    const week = toWinnerWeek([
      { ...base, user_id: null, display_name: null, weekly_points: 80, rank: 1, is_winner: true },
      { ...base, user_id: 'u-2', display_name: 'Jo', weekly_points: 60, rank: 2, is_winner: false },
    ] as unknown as Parameters<typeof toWinnerWeek>[0])
    expect(week?.winnerUserIds).toEqual(['deleted:0'])
    expect(week?.podium.map((m) => [m.userId, m.displayName, m.isWinner])).toEqual([
      ['deleted:0', 'Deleted member', true],
      ['u-2', 'Jo', false],
    ])
  })

  it('signOut ends every session with global and only this device by default', async () => {
    signOut.mockResolvedValue({ error: null })
    await authAdapter.signOut({ scope: 'global' })
    await authAdapter.signOut()
    expect(signOut.mock.calls).toEqual([[{ scope: 'global' }], [{ scope: 'local' }]])
  })
})

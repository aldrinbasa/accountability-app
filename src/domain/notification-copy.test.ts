import {
  joinNames,
  leftBeforeCloseText,
  NOTIFICATION_FALLBACK_TEXT,
  notificationText,
} from '@/domain/notification-copy'

const GROUP = { group_name: 'Sunday Reset' }

function line(type: string, params: Record<string, unknown>, targetKind: string | null = null) {
  return notificationText({ type, targetKind, params: { ...GROUP, ...params } }).line
}

describe('notificationText (Story 6.2 copy table)', () => {
  it('nudge and reminder name the habit and the group', () => {
    expect(line('nudge', { activity_name: 'Study' })).toBe(
      'Study is still due today · Sunday Reset',
    )
    expect(line('reminder', { activity_name: 'Gym' })).toBe(
      "Gym o'clock. Proofy says: snap it. · Sunday Reset",
    )
  })

  it('votes to cast: a questioned check-in and both freeze lines', () => {
    expect(
      line(
        'votes_to_cast',
        { challenger_name: 'Lena', owner_name: 'Dev', activity_name: 'Study' },
        'challenge',
      ),
    ).toBe("Lena questioned Dev's Study. Does this count? · Sunday Reset")
    expect(
      line(
        'votes_to_cast',
        { requester_name: 'Dev', activity_name: 'Study', day_label: 'Sat' },
        'freeze',
      ),
    ).toBe('Dev wants Study on Sat frozen. Approve or deny? · Sunday Reset')
    expect(
      line(
        'votes_to_cast',
        { requester_name: 'Dev', activity_name: 'Gym', day_label: null },
        'freeze',
      ),
    ).toBe('Dev wants one Gym session off this week. Approve or deny? · Sunday Reset')
  })

  it('vote results for the owner and the challenger, both outcomes, with tallies', () => {
    const base = { owner_name: 'Dev', activity_name: 'Study', counts_votes: 2, doesnt_votes: 1 }
    expect(line('vote_results', { ...base, role: 'owner', outcome: 'counts' }, 'checkin')).toBe(
      "Your Study check-in counts. 2 said it counts, 1 said it doesn't. · Sunday Reset",
    )
    expect(
      line(
        'vote_results',
        { ...base, role: 'owner', outcome: 'doesnt_count', counts_votes: 1, doesnt_votes: 2 },
        'checkin',
      ),
    ).toBe(
      "Your Study check-in didn't count. 2 said it doesn't count, 1 said it counts. · Sunday Reset",
    )
    expect(
      line('vote_results', { ...base, role: 'challenger', outcome: 'counts' }, 'checkin'),
    ).toBe("Dev's Study check-in counts. 2 said it counts, 1 said it doesn't. · Sunday Reset")
    expect(
      line(
        'vote_results',
        { ...base, role: 'challenger', outcome: 'doesnt_count', counts_votes: 1, doesnt_votes: 2 },
        'checkin',
      ),
    ).toBe(
      "Dev's Study check-in didn't count. 2 said it doesn't count, 1 said it counts. · Sunday Reset",
    )
  })

  it('leaves out a tally side with no votes, and the tally with none at all', () => {
    const base = { role: 'owner', owner_name: 'Dev', activity_name: 'Study' }
    expect(
      line(
        'vote_results',
        { ...base, outcome: 'counts', counts_votes: 2, doesnt_votes: 0 },
        'checkin',
      ),
    ).toBe('Your Study check-in counts. 2 said it counts. · Sunday Reset')
    expect(
      line(
        'vote_results',
        { ...base, outcome: 'doesnt_count', counts_votes: 0, doesnt_votes: 0 },
        'checkin',
      ),
    ).toBe("Your Study check-in didn't count. · Sunday Reset")
  })

  it('says why when a leaver ballot was dropped (Epic 5 retro Q2)', () => {
    expect(
      line(
        'vote_results',
        {
          role: 'owner',
          owner_name: 'Dev',
          activity_name: 'Study',
          outcome: 'counts',
          counts_votes: 1,
          doesnt_votes: 0,
          left_names: ['Ada'],
        },
        'checkin',
      ),
    ).toBe(
      'Your Study check-in counts. 1 said it counts. Ada left before it closed. · Sunday Reset',
    )
    expect(
      line(
        'vote_results',
        { activity_name: 'Study', outcome: 'denied', left_names: ['Ada', 'Sam'] },
        'freeze',
      ),
    ).toBe('Your Study freeze was denied. Ada and Sam left before it closed. · Sunday Reset')
  })

  it('freeze results', () => {
    expect(line('vote_results', { activity_name: 'Study', outcome: 'approved' }, 'freeze')).toBe(
      'Your Study freeze was approved. · Sunday Reset',
    )
    expect(line('vote_results', { activity_name: 'Study', outcome: 'denied' }, 'freeze')).toBe(
      'Your Study freeze was denied. · Sunday Reset',
    )
  })

  it("overturns (Epic 6 retro): the owner's new row and the earlier rows read overturned", () => {
    const owner = { role: 'owner', owner_name: 'Dev', activity_name: 'Study' }
    expect(
      line(
        'vote_results',
        { ...owner, outcome: 'counts', overturn: true, freeze_cancelled: false },
        'checkin',
      ),
    ).toBe('Your Study check-in counts now. The ruling was overturned. · Sunday Reset')
    expect(
      line(
        'vote_results',
        { ...owner, outcome: 'counts', overturn: true, freeze_cancelled: true },
        'checkin',
      ),
    ).toBe(
      'Your Study check-in counts now. The ruling was overturned. Your freeze on it is cancelled. · Sunday Reset',
    )
    const stale = { owner_name: 'Dev', activity_name: 'Study', counts_votes: 0, doesnt_votes: 1 }
    expect(
      line(
        'vote_results',
        { ...stale, role: 'owner', outcome: 'doesnt_count', overturned: true },
        'checkin',
      ),
    ).toBe(
      "Your Study check-in didn't count, but the ruling was overturned. It counts now. · Sunday Reset",
    )
    expect(
      line(
        'vote_results',
        { ...stale, role: 'challenger', outcome: 'doesnt_count', overturned: true },
        'checkin',
      ),
    ).toBe(
      "Dev's Study check-in didn't count, but the ruling was overturned. It counts now. · Sunday Reset",
    )
    expect(
      line(
        'vote_results',
        { activity_name: 'Study', outcome: 'approved', overturned: true },
        'freeze',
      ),
    ).toBe(
      'Your Study freeze was approved, then cancelled: the check-in counts again. · Sunday Reset',
    )
    // Only a real boolean flag counts; a denied freeze never reads cancelled.
    expect(line('vote_results', { ...owner, outcome: 'counts', overturn: 'yes' }, 'checkin')).toBe(
      'Your Study check-in counts. · Sunday Reset',
    )
    expect(
      line(
        'vote_results',
        { activity_name: 'Study', outcome: 'denied', overturned: true },
        'freeze',
      ),
    ).toBe('Your Study freeze was denied. · Sunday Reset')
  })

  it('overtaken and weekly winner carry the group inside the sentence', () => {
    expect(line('overtaken', { passer_name: 'Marco' })).toBe(
      'Marco just passed you on Sunday Reset.',
    )
    expect(line('weekly_winner', { winner_count: 1 })).toBe(
      'Sunday Reset has a winner. Come see who.',
    )
    expect(line('weekly_winner', { winner_count: 2 })).toBe(
      'Sunday Reset has winners. Come see who.',
    )
  })

  it('the row text drops the " · {Group}" suffix and keeps the group name apart', () => {
    expect(
      notificationText({
        type: 'nudge',
        targetKind: null,
        params: { ...GROUP, activity_name: 'Study' },
      }),
    ).toEqual({
      text: 'Study is still due today',
      groupName: 'Sunday Reset',
      line: 'Study is still due today · Sunday Reset',
    })
  })

  it('falls back for an unknown type or missing fields, never throwing', () => {
    expect(line('mystery', {})).toBe(NOTIFICATION_FALLBACK_TEXT)
    expect(line('weekly_winner', { winner_count: 0 })).toBe(NOTIFICATION_FALLBACK_TEXT)
    expect(line('nudge', {})).toBe(NOTIFICATION_FALLBACK_TEXT)
    expect(line('vote_results', { activity_name: 'Study', outcome: 'maybe' }, 'checkin')).toBe(
      NOTIFICATION_FALLBACK_TEXT,
    )
    expect(
      notificationText({ type: 'overtaken', targetKind: null, params: { passer_name: 'Marco' } })
        .line,
    ).toBe(NOTIFICATION_FALLBACK_TEXT)
    expect(
      notificationText({ type: 'nudge', targetKind: null, params: { activity_name: 'Study' } })
        .line,
    ).toBe('Study is still due today')
  })

  it('joins names', () => {
    expect(joinNames(['Ada'])).toBe('Ada')
    expect(joinNames(['Ada', 'Sam'])).toBe('Ada and Sam')
    expect(joinNames(['Ada', 'Sam', 'Lee'])).toBe('Ada, Sam and Lee')
  })

  it('says who left before it closed (Story 6.6), or nothing', () => {
    expect(leftBeforeCloseText([])).toBe('')
    expect(leftBeforeCloseText(['Ada'])).toBe('Ada left before it closed.')
    expect(leftBeforeCloseText(['Ada', 'Sam'])).toBe('Ada and Sam left before it closed.')
  })
})

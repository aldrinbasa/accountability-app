import { ERROR_COPY } from '@/domain/error-codes'
import {
  DEFAULT_NOTIFICATION_PREFS,
  NOTIFICATION_PREF_TYPES,
  NOTIFICATION_PREFS_COPY,
  isNotificationPrefType,
  prefToastId,
  prefsFromRows,
  withPref,
} from '@/domain/notification-prefs'

describe('notification prefs (Story 6.8)', () => {
  it('lists the five switchable types in Settings order, with their labels', () => {
    expect(NOTIFICATION_PREF_TYPES.map((type) => NOTIFICATION_PREFS_COPY.labels[type])).toEqual([
      '19:00 nudge',
      'Votes to cast',
      'Vote results',
      'Someone passed you',
      'Weekly winner',
    ])
  })

  it('a reminder is not a switchable type', () => {
    expect(isNotificationPrefType('reminder')).toBe(false)
    expect(isNotificationPrefType('nudge')).toBe(true)
    expect(isNotificationPrefType(null)).toBe(false)
  })

  it('no rows: every type on', () => {
    expect(prefsFromRows([])).toEqual(DEFAULT_NOTIFICATION_PREFS)
    expect(Object.values(DEFAULT_NOTIFICATION_PREFS).every(Boolean)).toBe(true)
  })

  it('saved rows override the default; unknown types are skipped', () => {
    expect(
      prefsFromRows([
        { type: 'nudge', enabled: false },
        { type: 'vote_results', enabled: true },
        { type: 'something_new', enabled: false },
      ]),
    ).toEqual({ ...DEFAULT_NOTIFICATION_PREFS, nudge: false })
  })

  it('withPref switches one type and leaves the rest', () => {
    const prefs = withPref(DEFAULT_NOTIFICATION_PREFS, 'overtaken', false)
    expect(prefs).toEqual({ ...DEFAULT_NOTIFICATION_PREFS, overtaken: false })
    expect(DEFAULT_NOTIFICATION_PREFS.overtaken).toBe(true)
  })

  it('copy', () => {
    expect(NOTIFICATION_PREFS_COPY.allGroups).toBe('Applies to all your groups.')
    expect(NOTIFICATION_PREFS_COPY.pushBlocked).toBe(
      'Push is blocked on this device. These still show in your notifications list.',
    )
    expect(NOTIFICATION_PREFS_COPY.offline).toBe("Couldn't save. You're offline.")
    expect(NOTIFICATION_PREFS_COPY.failed).toBe("Couldn't save. Try again.")
    expect(prefToastId('nudge')).toBe('notification-pref-nudge')
    expect(ERROR_COPY.invalid_type).toBeTruthy()
  })
})

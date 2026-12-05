import { timeLeft, timeLeftCaps, timeLeftShort, timeLeftSpoken } from '@/domain/countdown'

const NOW = new Date('2026-11-16T10:00:00Z')
const at = (ms: number) => new Date(NOW.getTime() + ms).toISOString()

describe('timeLeft (Epic 6 retro D4)', () => {
  it('exactly 1 h reads in hours; 59m59s in minutes; under a minute clamps to 1 min', () => {
    expect(timeLeft(at(3_600_000), NOW)).toEqual({ unit: 'hour', n: 1 })
    expect(timeLeft(at(3_599_000), NOW)).toEqual({ unit: 'minute', n: 59 })
    expect(timeLeft(at(10_000), NOW)).toEqual({ unit: 'minute', n: 1 })
    expect(timeLeft(at(21 * 3_600_000 + 59 * 60_000), NOW)).toEqual({ unit: 'hour', n: 21 })
  })

  it('zero, past and malformed read null', () => {
    expect(timeLeft(at(0), NOW)).toBeNull()
    expect(timeLeft(at(-60_000), NOW)).toBeNull()
    expect(timeLeft('not a date', NOW)).toBeNull()
  })

  it('formats caps, short and spoken, singular vs plural', () => {
    expect(timeLeftCaps({ unit: 'hour', n: 21 })).toBe('21 H LEFT')
    expect(timeLeftCaps({ unit: 'minute', n: 5 })).toBe('5 MIN LEFT')
    expect(timeLeftShort({ unit: 'hour', n: 21 })).toBe('21 h left')
    expect(timeLeftShort({ unit: 'minute', n: 5 })).toBe('5 min left')
    expect(timeLeftSpoken({ unit: 'hour', n: 1 })).toBe('1 hour left')
    expect(timeLeftSpoken({ unit: 'hour', n: 2 })).toBe('2 hours left')
    expect(timeLeftSpoken({ unit: 'minute', n: 1 })).toBe('1 minute left')
    expect(timeLeftSpoken({ unit: 'minute', n: 30 })).toBe('30 minutes left')
  })
})

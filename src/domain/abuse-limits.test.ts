import { AuthError } from '@/domain/auth'
import { AUTH_COPY, sendErrorCopy } from '@/domain/auth-errors'
import { challengeFailure, challengeFailureText } from '@/domain/challenge'
import { errorCopy, ERROR_COPY, RATE_LIMITED_COPY } from '@/domain/error-codes'
import {
  heldBannerText,
  holdUntil,
  isHeld,
  isTerminalPostError,
  OUTBOX_HOLD_FALLBACK_MS,
} from '@/domain/outbox'

/** Story 7.3: `rate_limited` copy per action, the sign-in errors and the held check-in rules. */

describe('rate_limited copy per action', () => {
  it('words each action as the ACs say', () => {
    expect(RATE_LIMITED_COPY.invite).toBe("That's 20 open invites. Let some expire first.")
    expect(RATE_LIMITED_COPY.reminder).toBe('10 reminders is the max for one habit.')
    expect(RATE_LIMITED_COPY.challenge).toBe(
      "That's 20 questioned check-ins today. Try again tomorrow.",
    )
    expect(heldBannerText('Gym')).toBe(
      "That's 30 check-ins today, the daily max. Your Gym photo will try again tomorrow.",
    )
  })

  it('the table copy for rate_limited is the reminder line (the Plan sheet Field error)', () => {
    expect(errorCopy('rate_limited')).toBe('10 reminders is the max for one habit.')
    expect(ERROR_COPY.rate_limited).toBe(RATE_LIMITED_COPY.reminder)
  })

  it('a challenge over the cap is its own failure with the cap line', () => {
    expect(challengeFailure('rate_limited')).toBe('limited')
    expect(challengeFailureText('limited')).toBe(RATE_LIMITED_COPY.challenge)
  })

  it('no copy says "commitment"', () => {
    const lines = [...Object.values(RATE_LIMITED_COPY), heldBannerText('Gym')]
    for (const line of lines) expect(line.toLowerCase()).not.toContain('commitment')
  })
})

describe('sign-in send errors', () => {
  it('maps 429, a refused captcha, offline and anything else', () => {
    expect(sendErrorCopy(new AuthError('rate_limited'))).toBe(
      'Too many tries. Wait a few minutes, then try again.',
    )
    expect(sendErrorCopy(new AuthError('captcha_failed'))).toBe(
      "Couldn't check you're a person. Try again.",
    )
    expect(sendErrorCopy(new AuthError('network'))).toBe(AUTH_COPY.offline)
    expect(sendErrorCopy(new AuthError('unknown'))).toBe(AUTH_COPY.sendFailed)
    expect(sendErrorCopy(new Error('boom'))).toBe(AUTH_COPY.sendFailed)
  })
})

describe('held check-ins (outbox)', () => {
  const now = Date.parse('2026-11-18T20:00:00Z')

  it('rate_limited is not terminal: the photo is kept', () => {
    expect(isTerminalPostError('rate_limited')).toBe(false)
  })

  it('holds until the server time in DETAIL', () => {
    expect(holdUntil('{"retry_at":"2026-11-19T00:00:00+00:00"}', now)).toBe(
      Date.parse('2026-11-19T00:00:00Z'),
    )
  })

  it('falls back to an hour for a missing, unreadable or past time', () => {
    expect(holdUntil(null, now)).toBe(now + OUTBOX_HOLD_FALLBACK_MS)
    expect(holdUntil('not json', now)).toBe(now + OUTBOX_HOLD_FALLBACK_MS)
    expect(holdUntil('{"retry_at":"soon"}', now)).toBe(now + OUTBOX_HOLD_FALLBACK_MS)
    expect(holdUntil('{"retry_at":"2026-11-18T19:00:00Z"}', now)).toBe(
      now + OUTBOX_HOLD_FALLBACK_MS,
    )
  })

  it('isHeld: a missing field (entries from before 7.3) or a passed time is not held', () => {
    expect(isHeld({}, now)).toBe(false)
    expect(isHeld({ heldUntil: null }, now)).toBe(false)
    expect(isHeld({ heldUntil: now + 1 }, now)).toBe(true)
    expect(isHeld({ heldUntil: now }, now)).toBe(false)
  })
})

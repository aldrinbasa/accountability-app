import { isAuthError, OTP_EXPIRY_MS } from '@/domain/auth'

/** Every sign-in message, in one table (AD-14 style). Copy from EXPERIENCE.md and the 1.3 ACs. */
export const AUTH_COPY = {
  invalidEmail: "That doesn't look like an email address.",
  offline: "You're offline. Connect to sign in.",
  sendFailed: "Couldn't send the email. Try again.",
  codeWrong: "That code doesn't match. Use the newest email.",
  codeExpired: 'That code expired.',
  sendNewOne: 'Send a new one',
  googleFailed: "Couldn't sign in with Google. Try again.",
  signInFailed: "Couldn't sign in. Try again.",
  signOutFailed: "Couldn't sign out. Try again.",
  // Story 7.3: the Turnstile check failed, timed out or could not load, or Auth refused its token.
  captchaFailed: "Couldn't check you're a person. Try again.",
  // Story 7.3: Auth answered 429 (rate limits in supabase/config.toml).
  tooManyTries: 'Too many tries. Wait a few minutes, then try again.',
} as const

/**
 * The Field error for a failed "Send code" or "Resend code": offline, too many tries (429), the
 * captcha refused, else the plain send failure.
 */
export function sendErrorCopy(error: unknown): string {
  if (!isAuthError(error)) return AUTH_COPY.sendFailed
  switch (error.code) {
    case 'network':
      return AUTH_COPY.offline
    case 'rate_limited':
      return AUTH_COPY.tooManyTries
    case 'captcha_failed':
      return AUTH_COPY.captchaFailed
    default:
      return AUTH_COPY.sendFailed
  }
}

export interface CodeErrorCopy {
  message: string
  /** Show the "Send a new one" link next to the message. */
  offerResend: boolean
}

/**
 * Supabase answers a wrong code and an expired code with the same error, so the app decides:
 * rejected within 15 min of the last send means wrong; from 15:00 on it means expired.
 * Without a known send time the code can only be treated as expired.
 */
export function codeErrorCopy(sentAt: number | null, now: number): CodeErrorCopy {
  if (sentAt !== null && now - sentAt < OTP_EXPIRY_MS) {
    return { message: AUTH_COPY.codeWrong, offerResend: false }
  }
  return { message: AUTH_COPY.codeExpired, offerResend: true }
}

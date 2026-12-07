import {
  isAuthApiError,
  isAuthRetryableFetchError,
  type Session,
  type User,
} from '@supabase/supabase-js'
import { AuthError, type AuthErrorCode, type AuthUser } from '@/domain/auth'
import type { BackendPort } from '@/ports/backend-port'
import { supabase } from '@/adapters/supabase/client'

/**
 * The auth area of `BackendPort` (Story 1.3), moved out of `backend-adapter.ts` in Story 6.1 (Epic 5
 * retro A5: split the adapter by area). Spread into `supabaseBackendAdapter`.
 */

function metadataString(metadata: Record<string, unknown>, key: string): string | null {
  const value = metadata[key]
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

/**
 * The provider's given name, for prefilling Setup: Google's `given_name`, else the first word of
 * `full_name` or `name`. Email sign-ins have none.
 */
export function givenNameOf(metadata: Record<string, unknown> | null | undefined): string | null {
  if (!metadata) return null
  const given = metadataString(metadata, 'given_name')
  if (given) return given
  const full = metadataString(metadata, 'full_name') ?? metadataString(metadata, 'name')
  return full ? (full.split(/\s+/)[0] ?? null) : null
}

function toAuthUser(user: User): AuthUser {
  const givenName = givenNameOf(user.user_metadata)
  return { id: user.id, email: user.email ?? null, ...(givenName ? { givenName } : {}) }
}

function sessionUser(session: Session | null): AuthUser | null {
  return session?.user ? toAuthUser(session.user) : null
}

/**
 * Maps a supabase-js error onto an `AuthErrorCode`. `rejected` is the code for "the token was
 * refused" in the calling context: Supabase returns one error (`otp_expired`, 403) for a wrong and
 * an expired code, and the app tells them apart by time (src/domain/auth-errors.ts).
 */
function toAuthError(error: unknown, rejected: AuthErrorCode = 'unknown'): AuthError {
  // A fetch that never got a response (offline, DNS, CORS) surfaces as a retryable error, status 0.
  if (isAuthRetryableFetchError(error) && error.status === 0) {
    return new AuthError('network', error.message)
  }
  if (isAuthApiError(error)) {
    if (error.status === 429 || error.code?.startsWith('over_')) {
      return new AuthError('rate_limited', error.message)
    }
    // Story 7.3: Auth refused the captcha token (400 `captcha_failed`).
    if (error.code === 'captcha_failed') {
      return new AuthError('captcha_failed', error.message)
    }
    if (
      rejected !== 'unknown' &&
      (error.code === 'otp_expired' || error.status === 403 || error.status === 401)
    ) {
      return new AuthError(rejected, error.message)
    }
  }
  const message = error instanceof Error ? error.message : String(error)
  return new AuthError('unknown', message)
}

function requireUser(user: User | null | undefined, rejected: AuthErrorCode): AuthUser {
  if (!user) throw new AuthError(rejected, 'No user in the auth response')
  return toAuthUser(user)
}

type AuthArea =
  | 'getSession'
  | 'onAuthChange'
  | 'sendEmailCode'
  | 'verifyEmailCode'
  | 'verifyEmailLink'
  | 'exchangeOAuthCode'
  | 'signInWithGoogle'
  | 'signOut'

export const authAdapter: Pick<BackendPort, AuthArea> = {
  async getSession() {
    const { data, error } = await supabase.auth.getSession()
    if (error) throw toAuthError(error)
    return sessionUser(data.session)
  },

  onAuthChange(callback) {
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      callback(sessionUser(session))
    })
    return () => data.subscription.unsubscribe()
  },

  async sendEmailCode(email, redirectTo, captchaToken) {
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: {
        emailRedirectTo: redirectTo,
        shouldCreateUser: true,
        // Story 7.3: only when the captcha is on (Auth ignores a missing token while it is off).
        ...(captchaToken ? { captchaToken } : {}),
      },
    })
    if (error) throw toAuthError(error)
  },

  async verifyEmailCode(email, code) {
    const { data, error } = await supabase.auth.verifyOtp({ email, token: code, type: 'email' })
    if (error) throw toAuthError(error, 'code_rejected')
    return requireUser(data.user, 'code_rejected')
  },

  async verifyEmailLink(tokenHash) {
    const { data, error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: 'email' })
    if (error) throw toAuthError(error, 'link_rejected')
    return requireUser(data.user, 'link_rejected')
  },

  async exchangeOAuthCode(code) {
    const { data, error } = await supabase.auth.exchangeCodeForSession(code)
    if (error) throw toAuthError(error)
    return requireUser(data.user, 'unknown')
  },

  async signInWithGoogle(redirectTo) {
    // Plain OAuth redirect (PKCE: the code verifier waits in storage until exchangeOAuthCode).
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo },
    })
    if (error) throw toAuthError(error)
  },

  async signOut(options) {
    // This device only by default: the Safari tab and the installed iOS app hold separate sessions,
    // and signing out of one should not end the other. A deleted account ends them all (Story 7.2).
    const { error } = await supabase.auth.signOut({ scope: options?.scope ?? 'local' })
    if (error) throw toAuthError(error)
  },
}

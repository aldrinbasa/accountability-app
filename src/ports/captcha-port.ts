/**
 * The sign-in captcha (Story 7.3): a managed Cloudflare Turnstile widget on email sign-in.
 * Implemented in src/adapters/captcha, wired only in src/app/composition.ts. Off when the build has
 * no site key (`VITE_TURNSTILE_SITE_KEY`), and then sign-in sends no token.
 */
export interface CaptchaPort {
  /** True when this build has a site key, so email sign-in must pass a token. */
  readonly enabled: boolean
  /**
   * Runs a fresh managed widget inside `container` (replacing any earlier one there) and resolves
   * with its one-time token. Rejects when the widget fails, times out or its script can't load
   * (blocked, offline).
   */
  getToken(container: HTMLElement): Promise<string>
}

import type { CaptchaPort } from '@/ports/captcha-port'

/**
 * Cloudflare Turnstile behind `CaptchaPort` (Story 7.3). The script loads on the first token request
 * (explicit rendering), never at app start. Each request renders a new managed widget with
 * `appearance: 'interaction-only'`: it stays invisible unless Cloudflare wants a tap. Errors are not
 * retried by the widget; the caller shows the Field error and the next tap asks again.
 */

export const TURNSTILE_SCRIPT_URL =
  'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'

/** How long the script may take to load before the request fails. */
export const TURNSTILE_LOAD_TIMEOUT_MS = 10_000

/** How long one widget may take (an interactive check included) before the request fails. */
export const TURNSTILE_TOKEN_TIMEOUT_MS = 120_000

interface TurnstileRenderOptions {
  sitekey: string
  action?: string
  appearance?: 'always' | 'execute' | 'interaction-only'
  retry?: 'auto' | 'never'
  'refresh-expired'?: 'auto' | 'manual' | 'never'
  callback?: (token: string) => void
  'error-callback'?: (code?: string) => boolean | void
  'expired-callback'?: () => void
  'timeout-callback'?: () => void
}

/** The part of `window.turnstile` the adapter uses. */
export interface TurnstileApi {
  render(container: HTMLElement, options: TurnstileRenderOptions): string | null | undefined
  remove(widgetId: string): void
}

declare global {
  interface Window {
    turnstile?: TurnstileApi
  }
}

let loading: Promise<TurnstileApi> | null = null

function loadTurnstile(timeoutMs: number): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile)
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = TURNSTILE_SCRIPT_URL
    script.async = true
    const fail = (reason: string) => {
      window.clearTimeout(timer)
      script.remove()
      loading = null
      reject(new Error(reason))
    }
    const timer = window.setTimeout(() => fail('turnstile_load_timeout'), timeoutMs)
    script.onload = () => {
      window.clearTimeout(timer)
      if (window.turnstile) resolve(window.turnstile)
      else fail('turnstile_missing')
    }
    script.onerror = () => fail('turnstile_load_failed')
    document.head.appendChild(script)
  })
  return loading
}

export interface TurnstileAdapterOptions {
  /** The environment's site key; empty or missing turns the captcha off. */
  siteKey: string | undefined
  loadTimeoutMs?: number
  tokenTimeoutMs?: number
}

export function createTurnstileAdapter({
  siteKey,
  loadTimeoutMs = TURNSTILE_LOAD_TIMEOUT_MS,
  tokenTimeoutMs = TURNSTILE_TOKEN_TIMEOUT_MS,
}: TurnstileAdapterOptions): CaptchaPort {
  const key = siteKey?.trim() ?? ''
  // The widget each container holds, removed before the next one renders there.
  const widgets = new WeakMap<HTMLElement, string>()

  return {
    enabled: key !== '',
    async getToken(container) {
      if (key === '') throw new Error('captcha_off')
      const turnstile = await loadTurnstile(loadTimeoutMs)
      const earlier = widgets.get(container)
      if (earlier !== undefined) {
        widgets.delete(container)
        try {
          turnstile.remove(earlier)
        } catch {
          // Already gone.
        }
      }
      container.replaceChildren()

      return new Promise<string>((resolve, reject) => {
        let settled = false
        const settle = (finish: () => void) => {
          if (settled) return
          settled = true
          window.clearTimeout(timer)
          finish()
        }
        const fail = (reason: string) => settle(() => reject(new Error(reason)))
        const timer = window.setTimeout(() => fail('turnstile_timeout'), tokenTimeoutMs)
        try {
          const id = turnstile.render(container, {
            sitekey: key,
            action: 'signin',
            appearance: 'interaction-only',
            retry: 'never',
            'refresh-expired': 'never',
            callback: (token) => settle(() => resolve(token)),
            'error-callback': () => {
              fail('turnstile_error')
              return true
            },
            'expired-callback': () => fail('turnstile_expired'),
            'timeout-callback': () => fail('turnstile_timeout'),
          })
          if (typeof id === 'string') widgets.set(container, id)
          else fail('turnstile_render_failed')
        } catch {
          fail('turnstile_render_failed')
        }
      })
    },
  }
}

/** Tests only: forget a loaded or loading script. */
export function resetTurnstileLoader(): void {
  loading = null
}

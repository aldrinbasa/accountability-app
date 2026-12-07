import { createContext, useContext } from 'react'
import type { CaptchaPort } from '@/ports/captcha-port'

/**
 * The sign-in captcha (Story 7.3): `adapters.captcha` in the app (src/app/app.tsx). Without a
 * provider (most tests) the captcha is off, exactly like a build without a site key.
 */
export const CaptchaContext = createContext<CaptchaPort | null>(null)

const CAPTCHA_OFF: CaptchaPort = {
  enabled: false,
  getToken: () => Promise.reject(new Error('captcha_off')),
}

export function useCaptcha(): CaptchaPort {
  return useContext(CaptchaContext) ?? CAPTCHA_OFF
}

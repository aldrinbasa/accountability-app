import { vi } from 'vitest'
import type { CaptchaPort } from '@/ports/captcha-port'

export interface FakeCaptcha extends CaptchaPort {
  getToken: ReturnType<typeof vi.fn<CaptchaPort['getToken']>>
}

/**
 * A captcha that is on and hands out `token-1`, `token-2`, … (one per request), unless a test
 * makes `getToken` reject (`mockRejectedValueOnce`).
 */
export function createFakeCaptcha(): FakeCaptcha {
  let issued = 0
  return {
    enabled: true,
    getToken: vi.fn<CaptchaPort['getToken']>(async () => {
      issued += 1
      return `token-${issued}`
    }),
  }
}

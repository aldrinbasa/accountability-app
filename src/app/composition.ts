// Composition root: the only file in src/app that may import adapters and ports (enforced by
// eslint-plugin-boundaries). It wires concrete adapters into the ports that src/data depends on.
import { cameraAdapter } from '@/adapters/camera/camera-adapter'
import { createTurnstileAdapter } from '@/adapters/captcha/turnstile-adapter'
import { webpEncoder } from '@/adapters/image/webp-encoder'
import { pushAdapter } from '@/adapters/push/push-adapter'
import { supabaseBackendAdapter } from '@/adapters/supabase/backend-adapter'
import type { BackendPort } from '@/ports/backend-port'
import type { CameraPort } from '@/ports/camera-port'
import type { CaptchaPort } from '@/ports/captcha-port'
import type { ImageEncodePort } from '@/ports/image-encode-port'
import type { PushPort } from '@/ports/push-port'

export interface Adapters {
  backend: BackendPort
  /** The one camera module (AD-13); the camera session in src/data drives it. */
  camera: CameraPort
  /** WebP encoding for check-in photos, with the WASM fallback (Story 3.2). */
  imageEncoder: ImageEncodePort
  /** Web Push: state, the permission ask, the device subscription (Story 6.1). */
  push: PushPort
  /** The sign-in captcha (Story 7.3): Turnstile, off without `VITE_TURNSTILE_SITE_KEY`. */
  captcha: CaptchaPort
}

export const adapters: Adapters = {
  backend: supabaseBackendAdapter,
  camera: cameraAdapter,
  imageEncoder: webpEncoder,
  push: pushAdapter,
  captcha: createTurnstileAdapter({ siteKey: import.meta.env.VITE_TURNSTILE_SITE_KEY }),
}

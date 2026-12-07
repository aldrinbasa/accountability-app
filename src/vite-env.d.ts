/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/react" />

interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL?: string
  readonly VITE_SUPABASE_ANON_KEY?: string
  /** The environment's VAPID public key (Story 6.1); without it push reads `unsupported`. */
  readonly VITE_VAPID_PUBLIC_KEY?: string
  /** The environment's Cloudflare Turnstile site key (Story 7.3); without it sign-in has no captcha. */
  readonly VITE_TURNSTILE_SITE_KEY?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

/**
 * True in dev and Vercel Preview builds (false when `VERCEL_ENV` is `production`): logs the camera's
 * tap-to-first-frame time (Story 3.1). Set by `define` in vite.config.ts.
 */
declare const __PROOFY_LOG_CAMERA__: boolean

/**
 * The build version (Story 3.3): `VERCEL_GIT_COMMIT_SHA`, else `GITHUB_SHA`, else the build time.
 * The persisted query cache's `buster`. Set by `define` in vite.config.ts.
 */
declare const __PROOFY_BUILD_ID__: string

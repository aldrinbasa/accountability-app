import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

// The build version (Story 3.3): the persisted query cache's `buster`, so a new build never opens
// on data shaped by the old one. The deployed commit on Vercel, else the CI commit, else build time.
const buildId = process.env.VERCEL_GIT_COMMIT_SHA || process.env.GITHUB_SHA || `local-${Date.now()}`

// https://vite.dev/config/  |  Tailwind v4 uses the @tailwindcss/vite plugin (CSS-first, no tailwind.config.js)
export default defineConfig({
  define: {
    // Camera first-frame timing (Story 3.1): logged in dev and Vercel Preview builds, never in prod.
    __PROOFY_LOG_CAMERA__: JSON.stringify(process.env.VERCEL_ENV !== 'production'),
    __PROOFY_BUILD_ID__: JSON.stringify(buildId),
  },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      // Our own service worker (src/sw.ts). Workbox only injects the precache manifest into it.
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      // Prompt-to-refresh: a new worker waits until the member taps Update on the "Update ready."
      // toast (src/app/update-prompt.tsx) or the app cold-starts again. No clientsClaim/skipWaiting.
      registerType: 'prompt',
      injectRegister: false,
      manifest: {
        name: 'Proofy',
        short_name: 'Proofy',
        description: 'Commit with your friends, prove it with a photo.',
        id: '/',
        start_url: '/today',
        scope: '/',
        display: 'standalone',
        background_color: '#F6EEE3',
        theme_color: '#F6EEE3',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          {
            src: '/icons/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      injectManifest: {
        // Fonts and icons are precached so the app renders offline after one visit; so are the two
        // WASM WebP encoders (Story 3.3), so an iPhone can encode a check-in photo offline.
        globPatterns: ['**/*.{js,css,html,svg,woff2,png,webmanifest,wasm}'],
      },
      devOptions: { enabled: false },
    }),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  optimizeDeps: {
    // The WASM WebP fallback (Story 3.2) loads its .wasm next to its own module; pre-bundling would
    // move the module away from it in dev.
    exclude: ['@jsquash/webp'],
  },
  server: {
    // Bind to the LAN so a phone on the same network can reach the dev server.
    host: true,
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    // Unit and component tests only (plus the Node tooling's rules, Story 7.6); e2e/** is
    // Playwright's (npm run test:e2e).
    include: ['src/**/*.test.{ts,tsx}', 'scripts/**/*.test.mjs'],
    css: true,
  },
})

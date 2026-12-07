import { useEffect, useState, type ReactNode } from 'react'
import { IsRestoringProvider, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from 'react-router/dom'
import { OFFLINE_COPY } from '@/domain/offline'
import { CameraPortContext } from '@/app/camera-port-context'
import { adapters } from '@/app/composition'
import { createAppRouter } from '@/app/router'
import { UpdatePrompt } from '@/app/update-prompt'
import { clearAccountDeviceState } from '@/data/account-device-state'
import { useAuthSession } from '@/data/auth-session'
import { BackendProvider } from '@/data/backend-context'
import { CaptchaContext } from '@/data/captcha-context'
import { ImageEncoderContext } from '@/data/image-encoder-context'
import { resetNotificationPrefFlips } from '@/data/notification-prefs'
import { clearPhotoCache } from '@/data/photo-url'
import { clearPostMoment } from '@/data/post-moment'
import { dropPushOnSessionEnd, PushPortContext } from '@/data/push'
import { usePushSubscriptionSync } from '@/data/push-session'
import { createAppQueryClient } from '@/data/query-client'
import {
  createQueryPersistence,
  useRestoringQueryCache,
  type QueryPersistence,
} from '@/data/query-persistence'
import { showToast } from '@/ui/toast'
import { Toaster } from '@/ui/toaster'
import { armFocusSwitchNotice, groupOfLink } from '@/features/group/focus-switch-notice'

/** One "Couldn't refresh." toast at a time; a new failure replaces it. */
const REFRESH_FAILED_TOAST_ID = 'refresh-failed'

/** Queries hold off until the signed-in user's saved cache is restored (Story 3.3). */
/**
 * Signed out (also a session that expired while the app was closed): no account's photos stay in
 * the service worker's cache for the next account to read offline (Story 3.4).
 */
function ClearPhotosWhenSignedOut() {
  const { status } = useAuthSession()
  useEffect(() => {
    if (status === 'signed-out') void clearPhotoCache()
  }, [status])
  return null
}

/** Keeps this device's push subscription saved while signed in and allowed (Story 6.1). */
function PushSubscriptionSync() {
  usePushSubscriptionSync()
  return null
}

function RestoredQueryCache({
  persistence,
  children,
}: {
  persistence: QueryPersistence
  children: ReactNode
}) {
  const restoring = useRestoringQueryCache(persistence)
  return <IsRestoringProvider value={restoring}>{children}</IsRestoringProvider>
}

export function App() {
  const [queryClient] = useState(() =>
    createAppQueryClient({
      onRefreshFailed: (retry) =>
        showToast(OFFLINE_COPY.refreshFailed, {
          variant: 'error',
          id: REFRESH_FAILED_TOAST_ID,
          action: { label: OFFLINE_COPY.retry, onClick: retry },
        }),
    }),
  )
  const [persistence] = useState(() =>
    createQueryPersistence(queryClient, { buster: __PROOFY_BUILD_ID__ }),
  )
  const [router] = useState(createAppRouter)

  // A tapped notification asks an open window to route (Story 6.1): in place, no reload. The
  // shell then says "Switched to {Group}." when it moved the focus (Story 6.2).
  useEffect(
    () =>
      adapters.push.onOpenUrl((path) => {
        armFocusSwitchNotice(groupOfLink(path))
        void router.navigate(path)
      }),
    [router],
  )

  return (
    <QueryClientProvider client={queryClient}>
      <PushPortContext.Provider value={adapters.push}>
        {/* A session that ends (sign-out, other tab, expiry, another account) stops saving the
          query cache and deletes that user's saved copy, then drops every cached query and the
          account's device state (focused group, last-seen member counts) and the cached photos. The check-in outbox
          stays on the device (only a confirmed sign-out in Settings clears it). */}
        <BackendProvider
          backend={adapters.backend}
          onSignedOut={() => {
            void persistence.stop()
            queryClient.clear()
            // Story 6.8: an old account's pref save that answers later writes nothing.
            resetNotificationPrefFlips(queryClient)
            clearAccountDeviceState()
            clearPostMoment()
            // Story 6.1: the old account's pushes stop landing on this device.
            dropPushOnSessionEnd(adapters.push)
            void clearPhotoCache()
          }}
        >
          <ClearPhotosWhenSignedOut />
          <PushSubscriptionSync />
          <RestoredQueryCache persistence={persistence}>
            <ImageEncoderContext.Provider value={adapters.imageEncoder}>
              <CameraPortContext.Provider value={adapters.camera}>
                <CaptchaContext.Provider value={adapters.captcha}>
                  <RouterProvider router={router} />
                </CaptchaContext.Provider>
              </CameraPortContext.Provider>
            </ImageEncoderContext.Provider>
          </RestoredQueryCache>
        </BackendProvider>
      </PushPortContext.Provider>
      <Toaster />
      <UpdatePrompt />
    </QueryClientProvider>
  )
}

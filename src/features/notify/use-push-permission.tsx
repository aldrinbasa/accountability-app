import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { BellRinging } from '@phosphor-icons/react'
import { INSTALL_BANNER_COPY, INSTALL_PATH } from '@/domain/install'
import { PUSH_COPY, type PushState } from '@/domain/push'
import { declinePushAsk, usePushState } from '@/data/push'
import { useTurnOnPush } from '@/data/push-session'
import { Banner } from '@/ui/banner'
import { showToast } from '@/ui/toast'
import { PushAskSticky } from '@/features/notify/push-ask-sticky'

/**
 * How a `requestPushPermission()` call ended. The feature that asked carries on whatever it is
 * (a reminder saves anyway): `granted` (subscribed and saved), `denied`, `dismissed` ("Not now", or
 * the OS prompt closed without a choice), `needs_install` (the install banner copy was shown),
 * `unsupported`, or `failed` (granted, but subscribing or saving failed; a toast said so).
 */
export type PushAskOutcome =
  'granted' | 'denied' | 'dismissed' | 'needs_install' | 'unsupported' | 'failed'

export interface PushPermissionFlow {
  state: PushState
  /** Starts the shared pre-permission flow (Story 6.1). Never shows the OS prompt by itself. */
  requestPushPermission: () => Promise<PushAskOutcome>
  /** What to render in context while the flow shows something: the Sticky or the install banner. */
  prompt: ReactNode
  /** The Sticky is showing. */
  asking: boolean
}

type Mode = 'idle' | 'ask' | 'install'

/**
 * The shared pre-permission flow (Story 6.1, UX-DR125). `default`: the yellow Sticky asks in context
 * and only its "Turn on" calls the OS prompt; `needs_install`: the Safari-tab banner copy with
 * "Show me how"; other states resolve at once. When the Sticky closes, focus goes back to where it
 * was only if the Sticky took it or focus is inside it (Epic 6 retro F8: a Time field that kept its
 * focus is never refocused, which would reopen the iOS picker).
 */
export function usePushPermission(): PushPermissionFlow {
  const state = usePushState()
  const turnOn = useTurnOnPush()
  const navigate = useNavigate()
  const { search } = useLocation()
  const [mode, setMode] = useState<Mode>('idle')
  const [busy, setBusy] = useState(false)
  const resolver = useRef<((outcome: PushAskOutcome) => void) | null>(null)
  const returnFocus = useRef<HTMLElement | null>(null)
  const stickyTookFocus = useRef(false)

  const settle = useCallback((outcome: PushAskOutcome) => {
    const resolve = resolver.current
    resolver.current = null
    resolve?.(outcome)
  }, [])

  // Leaving the screen mid-ask counts as "not now" for the caller (nothing stored).
  useEffect(() => () => settle('dismissed'), [settle])

  const close = useCallback(
    (outcome: PushAskOutcome) => {
      setMode('idle')
      settle(outcome)
      const target = returnFocus.current
      returnFocus.current = null
      // Back where it was when the Sticky took focus, or when the member moved into it (its
      // buttons unmount now); never when focus stayed on the field that opened it.
      const focusInSticky = document.activeElement?.closest('[data-component="push-ask"]') != null
      const restore = stickyTookFocus.current || focusInSticky
      stickyTookFocus.current = false
      if (restore && target?.isConnected) requestAnimationFrame(() => target.focus())
    },
    [settle],
  )

  const requestPushPermission = useCallback((): Promise<PushAskOutcome> => {
    settle('dismissed')
    switch (state) {
      case 'granted':
      case 'denied':
      case 'unsupported':
        return Promise.resolve(state)
      case 'needs_install':
        setMode('install')
        return Promise.resolve('needs_install')
      case 'default':
        returnFocus.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null
        stickyTookFocus.current = false
        setMode('ask')
        return new Promise((resolve) => {
          resolver.current = resolve
        })
    }
  }, [settle, state])

  async function onTurnOn() {
    if (busy) return
    setBusy(true)
    const result = await turnOn()
    setBusy(false)
    if (result === 'granted') {
      showToast(PUSH_COPY.turnedOn)
      close('granted')
    } else if (result === 'failed') {
      showToast(PUSH_COPY.turnOnFailed, { variant: 'error' })
      close('failed')
    } else if (result === 'denied') {
      close('denied')
    } else {
      // The OS prompt closed without a choice: like "Not now".
      declinePushAsk()
      close('dismissed')
    }
  }

  const asking = mode === 'ask' && (state === 'default' || busy)

  // The permission changed elsewhere while the Sticky waited (another tab, system settings).
  useEffect(() => {
    if (mode === 'ask' && state !== 'default' && !busy) {
      close(state === 'granted' || state === 'denied' ? state : 'unsupported')
    }
  }, [mode, state, busy, close])

  let prompt: ReactNode = null
  if (asking) {
    prompt = (
      <PushAskSticky
        busy={busy}
        onTookFocus={() => {
          stickyTookFocus.current = true
        }}
        onTurnOn={() => void onTurnOn()}
        onNotNow={() => {
          declinePushAsk()
          close('dismissed')
        }}
      />
    )
  } else if (mode === 'install' && state === 'needs_install') {
    prompt = (
      <Banner
        icon={BellRinging}
        action={{
          label: INSTALL_BANNER_COPY.showMeHow,
          onClick: () => void navigate({ pathname: INSTALL_PATH, search }),
        }}
      >
        {INSTALL_BANNER_COPY.text}
      </Banner>
    )
  }

  return { state, requestPushPermission, prompt, asking }
}

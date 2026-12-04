import {
  iosVersion,
  parsePushPayload,
  PUSH_COPY,
  pushHelpPlatform,
  pushNotificationContent,
  pushStateFrom,
  pushSyncDue,
  safeAppPath,
  showPushOffHint,
  type PushSignals,
} from '@/domain/push'

const IPHONE_17 =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1'
const IPHONE_16_4 =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 16_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.4 Mobile/15E148 Safari/604.1'
const IPHONE_16_3 =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 16_3_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.3 Mobile/15E148 Safari/604.1'
const IPHONE_CHROME =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/123.0.6312.52 Mobile/15E148 Safari/604.1'
const IPAD =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15'
const ANDROID =
  'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Mobile Safari/537.36'
const DESKTOP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36'

function signals(overrides: Partial<PushSignals> = {}): PushSignals {
  return {
    userAgent: ANDROID,
    maxTouchPoints: 5,
    standalone: false,
    hasPushManager: true,
    hasNotification: true,
    hasServiceWorker: true,
    permission: 'default',
    configured: true,
    ...overrides,
  }
}

// What iOS Safari exposes: in a tab no PushManager / Notification; installed on 16.4+ both.
const IOS_TAB = { hasPushManager: false, hasNotification: false, maxTouchPoints: 5 }
const IOS_APP = { standalone: true, maxTouchPoints: 5 }

describe('pushStateFrom', () => {
  it('reads an iOS Safari tab as needs_install', () => {
    expect(pushStateFrom(signals({ userAgent: IPHONE_17, ...IOS_TAB }))).toBe('needs_install')
    expect(pushStateFrom(signals({ userAgent: IPHONE_16_4, ...IOS_TAB }))).toBe('needs_install')
  })

  it('reads another iOS browser tab and an iPadOS tab (Mac agent) as needs_install', () => {
    expect(pushStateFrom(signals({ userAgent: IPHONE_CHROME, ...IOS_TAB }))).toBe('needs_install')
    expect(pushStateFrom(signals({ userAgent: IPAD, ...IOS_TAB }))).toBe('needs_install')
  })

  it('reads the installed iOS app (16.4+) by its permission', () => {
    expect(pushStateFrom(signals({ userAgent: IPHONE_16_4, ...IOS_APP }))).toBe('default')
    expect(
      pushStateFrom(signals({ userAgent: IPHONE_17, ...IOS_APP, permission: 'granted' })),
    ).toBe('granted')
    expect(pushStateFrom(signals({ userAgent: IPAD, ...IOS_APP, permission: 'denied' }))).toBe(
      'denied',
    )
  })

  it('reads iOS below 16.4 as unsupported, installed or not', () => {
    expect(pushStateFrom(signals({ userAgent: IPHONE_16_3, ...IOS_TAB }))).toBe('unsupported')
    expect(
      pushStateFrom(
        signals({
          userAgent: IPHONE_16_3,
          ...IOS_APP,
          hasPushManager: false,
          hasNotification: false,
        }),
      ),
    ).toBe('unsupported')
  })

  it('reads Android Chrome (tab or installed) by its permission', () => {
    expect(pushStateFrom(signals())).toBe('default')
    expect(pushStateFrom(signals({ standalone: true, permission: 'granted' }))).toBe('granted')
  })

  it('reads a desktop browser by its permission', () => {
    expect(pushStateFrom(signals({ userAgent: DESKTOP, maxTouchPoints: 0 }))).toBe('default')
    expect(
      pushStateFrom(signals({ userAgent: DESKTOP, maxTouchPoints: 0, permission: 'granted' })),
    ).toBe('granted')
  })

  it('reads a blocked permission as denied', () => {
    expect(pushStateFrom(signals({ permission: 'denied' }))).toBe('denied')
    expect(pushStateFrom(signals({ userAgent: DESKTOP, permission: 'denied' }))).toBe('denied')
  })

  it('reads a browser without PushManager, Notification or a service worker as unsupported', () => {
    expect(pushStateFrom(signals({ hasPushManager: false }))).toBe('unsupported')
    expect(pushStateFrom(signals({ hasNotification: false }))).toBe('unsupported')
    expect(pushStateFrom(signals({ hasServiceWorker: false }))).toBe('unsupported')
  })

  it('reads a build without a VAPID key as unsupported, before anything else', () => {
    expect(pushStateFrom(signals({ configured: false, permission: 'granted' }))).toBe('unsupported')
    expect(pushStateFrom(signals({ configured: false, userAgent: IPHONE_17, ...IOS_TAB }))).toBe(
      'unsupported',
    )
  })
})

describe('iosVersion', () => {
  it('reads the OS version from an iPhone agent, null otherwise', () => {
    expect(iosVersion(IPHONE_16_3)).toEqual([16, 3])
    expect(iosVersion(IPHONE_17)).toEqual([17, 4])
    expect(iosVersion(IPAD)).toBeNull()
    expect(iosVersion(ANDROID)).toBeNull()
  })
})

describe('pushHelpPlatform', () => {
  it('picks the steps for the device', () => {
    expect(pushHelpPlatform(IPHONE_17, 5, true)).toBe('ios')
    expect(pushHelpPlatform(IPAD, 5, true)).toBe('ios')
    expect(pushHelpPlatform(ANDROID, 5, true)).toBe('android-app')
    expect(pushHelpPlatform(ANDROID, 5, false)).toBe('android-browser')
    expect(pushHelpPlatform(DESKTOP, 0, false)).toBe('desktop')
    for (const platform of ['ios', 'android-app', 'android-browser', 'desktop'] as const) {
      expect(PUSH_COPY.blockedSteps[platform].length).toBeGreaterThan(0)
    }
  })
})

describe('showPushOffHint', () => {
  const now = new Date('2026-12-04T10:00:00Z')
  const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString()

  it('shows when blocked, or undecided after a "Not now" to the ask', () => {
    expect(
      showPushOffHint({ push: 'denied', askDeclinedAt: null, hintDismissedAt: null }, now),
    ).toBe(true)
    expect(
      showPushOffHint({ push: 'default', askDeclinedAt: daysAgo(1), hintDismissedAt: null }, now),
    ).toBe(true)
  })

  it('stays hidden when never asked, allowed, or push cannot work here', () => {
    expect(
      showPushOffHint({ push: 'default', askDeclinedAt: null, hintDismissedAt: null }, now),
    ).toBe(false)
    for (const push of ['granted', 'needs_install', 'unsupported'] as const) {
      expect(showPushOffHint({ push, askDeclinedAt: daysAgo(1), hintDismissedAt: null }, now)).toBe(
        false,
      )
    }
  })

  it('comes back at most once a week after its own "Not now"', () => {
    const state = (hintDismissedAt: string) => ({
      push: 'denied' as const,
      askDeclinedAt: null,
      hintDismissedAt,
    })
    expect(showPushOffHint(state(daysAgo(6.9)), now)).toBe(false)
    expect(showPushOffHint(state(daysAgo(7)), now)).toBe(true)
    // Unreadable or in the future (a clock change): shown, never hidden for good.
    expect(showPushOffHint(state('junk'), now)).toBe(true)
    expect(showPushOffHint(state(daysAgo(-2)), now)).toBe(true)
  })
})

describe('pushSyncDue', () => {
  const now = new Date('2026-12-04T10:00:00Z')
  it('is due after a day, or when the stamp is unreadable or in the future', () => {
    expect(pushSyncDue('2026-12-03T10:00:01Z', now)).toBe(false)
    expect(pushSyncDue('2026-12-03T10:00:00Z', now)).toBe(true)
    expect(pushSyncDue('junk', now)).toBe(true)
    expect(pushSyncDue('2026-12-05T10:00:00Z', now)).toBe(true)
  })
})

describe('safeAppPath', () => {
  it('keeps same-origin app paths only', () => {
    expect(safeAppPath('/today?g=abc')).toBe('/today?g=abc')
    expect(safeAppPath('/feed/v/123')).toBe('/feed/v/123')
    expect(safeAppPath('//evil.example/x')).toBeNull()
    expect(safeAppPath('/\\evil.example')).toBeNull()
    expect(safeAppPath('https://evil.example')).toBeNull()
    expect(safeAppPath('today')).toBeNull()
    expect(safeAppPath('/to\nday')).toBeNull()
    expect(safeAppPath('/to\u007fday')).toBeNull()
    expect(safeAppPath('/to\u0085day')).toBeNull()
    expect(safeAppPath(42)).toBeNull()
    expect(safeAppPath(null)).toBeNull()
  })
})

describe('pushNotificationContent', () => {
  it('uses the payload title, body, tag and data.url', () => {
    expect(
      pushNotificationContent({
        title: 'Gym',
        body: 'Gym o’clock.',
        tag: 'n-1',
        data: { url: '/today?g=g1' },
      }),
    ).toEqual({ title: 'Gym', body: 'Gym o’clock.', tag: 'n-1', url: '/today?g=g1' })
  })

  it('falls back for a missing or malformed payload', () => {
    const fallback = {
      title: 'Proofy',
      body: 'Something new is waiting in Proofy.',
      tag: null,
      url: '/notifications',
    }
    expect(pushNotificationContent(null)).toEqual(fallback)
    expect(pushNotificationContent(parsePushPayload(null))).toEqual(fallback)
    expect(pushNotificationContent(parsePushPayload('not json'))).toEqual(fallback)
    expect(pushNotificationContent(parsePushPayload('"a string"'))).toEqual(fallback)
    expect(pushNotificationContent({ title: '  ', body: 7, data: 'x' })).toEqual(fallback)
  })

  it('builds a notification row payload from the copy and route tables (Story 6.2)', () => {
    const group = '11111111-1111-4111-8111-111111111111'
    const vote = '22222222-2222-4222-8222-222222222222'
    expect(
      pushNotificationContent({
        notification_id: 'n-9',
        type: 'votes_to_cast',
        group_id: group,
        target_kind: 'challenge',
        target_id: vote,
        week_start: null,
        params: {
          group_name: 'Sunday Reset',
          challenger_name: 'Lena',
          owner_name: 'Dev',
          activity_name: 'Study',
        },
      }),
    ).toEqual({
      title: 'Proofy',
      body: "Lena questioned Dev's Study. Does this count? · Sunday Reset",
      tag: 'n-9',
      url: `/feed/v/${vote}?g=${group}`,
    })
    // An unknown type from a newer server still shows, with the fallback line, on its group's Today.
    expect(
      pushNotificationContent({
        notification_id: 'n-1',
        type: 'later',
        group_id: group,
        params: [],
      }),
    ).toEqual({
      title: 'Proofy',
      body: 'Something new is waiting in Proofy.',
      tag: 'n-1',
      url: `/today?g=${group}`,
    })
  })

  it('never follows a url off the app', () => {
    expect(pushNotificationContent({ data: { url: 'https://evil.example' } }).url).toBe(
      '/notifications',
    )
  })
})

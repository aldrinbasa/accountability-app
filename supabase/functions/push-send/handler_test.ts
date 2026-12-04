import { assert, assertEquals } from '@std/assert'
import {
  BATCH_SIZE,
  type Deps,
  handlePushSend,
  NO_DATABASE_LOG,
  NOT_CONFIGURED_LOG,
  SECRET_HEADER,
} from './handler.ts'
import type { ClaimedRow, DeviceResult, PushTarget, RowOutcome } from './rules.ts'
import type { Sender, SendOptions } from './sender.ts'
import type { Store } from './store.ts'
import { NOW, row } from './test_support.ts'

const SECRET = 'a'.repeat(64)
const WRONG = 'b'.repeat(64)

/**
 * An in-memory stand-in for the database: pending rows, claim (skipping rows already claimed and
 * excluded ones), finish (retry back to pending, failed after 3 attempts) and subscriptions.
 */
function fakeStore(rows: ClaimedRow[]) {
  const status = new Map(rows.map((r) => [r.id, 'pending']))
  const attempts = new Map(rows.map((r) => [r.id, r.push_attempts]))
  const finished: { id: string; outcome: RowOutcome; gone: string[] }[] = []
  const deletedSubscriptions: string[] = []
  let claims = 0
  let secretChecks = 0
  const store: Store = {
    secretOk(secret) {
      secretChecks += 1
      return Promise.resolve(secret === SECRET)
    },
    claim(limit, exclude) {
      claims += 1
      const picked = rows
        .filter((r) => status.get(r.id) === 'pending' && !exclude.includes(r.id))
        .slice(0, limit)
      for (const r of picked) status.set(r.id, 'sending')
      return Promise.resolve(
        picked.map((r) => ({
          ...r,
          push_attempts: attempts.get(r.id) ?? 0,
          subscriptions: r.subscriptions.filter((s) => !deletedSubscriptions.includes(s.id)),
        })),
      )
    },
    finish(id, outcome, gone) {
      finished.push({ id, outcome, gone })
      deletedSubscriptions.push(...gone)
      if (outcome === 'retry') {
        const next = (attempts.get(id) ?? 0) + 1
        attempts.set(id, next)
        status.set(id, next >= 3 ? 'failed' : 'pending')
      } else {
        status.set(id, outcome)
      }
      return Promise.resolve()
    },
    close: () => Promise.resolve(),
  }
  return {
    store,
    status,
    attempts,
    finished,
    deletedSubscriptions,
    claims: () => claims,
    secretChecks: () => secretChecks,
  }
}

function fakeSender(result: (target: PushTarget) => DeviceResult) {
  const sent: { target: PushTarget; payload: string; options: SendOptions }[] = []
  const sender: Sender = {
    send(target, payload, options) {
      sent.push({ target, payload, options })
      return Promise.resolve(result(target))
    },
  }
  return { sender, sent }
}

function deps(store: Store | null, sender: Sender | null, logs: string[] = []): Deps {
  return {
    store,
    sender,
    now: () => NOW,
    log: (m) => logs.push(m),
    error: (m) => logs.push(`ERROR ${m}`),
  }
}

function request(secret?: string, method = 'POST'): Request {
  const headers = new Headers()
  if (secret !== undefined) headers.set(SECRET_HEADER, secret)
  return new Request('http://localhost/push-send', { method, headers })
}

const sub = (id: string, endpoint = `https://fcm.googleapis.com/fcm/send/${id}`): PushTarget => ({
  id,
  endpoint,
  p256dh: 'p',
  auth: 'a',
})

Deno.test('secret check: missing header → 401, no database call, no row touched', async () => {
  const db = fakeStore([row()])
  const push = fakeSender(() => 'ok')
  const response = await handlePushSend(request(), deps(db.store, push.sender))
  assertEquals(response.status, 401)
  assertEquals([db.secretChecks(), db.claims(), push.sent.length], [0, 0, 0])
})

Deno.test('secret check: wrong secret → 401, nothing claimed', async () => {
  const db = fakeStore([row()])
  const push = fakeSender(() => 'ok')
  const response = await handlePushSend(request(WRONG), deps(db.store, push.sender))
  assertEquals(response.status, 401)
  assertEquals([db.claims(), push.sent.length, db.status.get(row().id)], [0, 0, 'pending'])
})

Deno.test('secret check: a malformed secret → 401 without a database call', async () => {
  const db = fakeStore([row()])
  for (const secret of ['wrong', SECRET.toUpperCase(), `${SECRET}0`, ' '.repeat(64)]) {
    const response = await handlePushSend(
      request(secret),
      deps(db.store, fakeSender(() => 'ok').sender),
    )
    assertEquals(response.status, 401)
  }
  assertEquals([db.secretChecks(), db.claims()], [0, 0])
})

Deno.test('only POST', async () => {
  const db = fakeStore([row()])
  const response = await handlePushSend(request(SECRET, 'GET'), deps(db.store, null))
  assertEquals(response.status, 405)
  assertEquals(db.claims(), 0)
})

Deno.test(
  'not configured: no VAPID keys → 503 after the secret check, one log line, rows untouched',
  async () => {
    const db = fakeStore([row()])
    const logs: string[] = []
    const unauthorized = await handlePushSend(request(WRONG), deps(db.store, null, logs))
    assertEquals(unauthorized.status, 401)
    const response = await handlePushSend(request(SECRET), deps(db.store, null, logs))
    assertEquals(response.status, 503)
    assertEquals(logs, [`ERROR ${NOT_CONFIGURED_LOG}`])
    assertEquals([db.claims(), db.status.get(row().id)], [0, 'pending'])
  },
)

Deno.test('not configured: no database URL → 503 with its log line', async () => {
  const logs: string[] = []
  const response = await handlePushSend(
    request(SECRET),
    deps(null, fakeSender(() => 'ok').sender, logs),
  )
  assertEquals(response.status, 503)
  assertEquals(logs, [`ERROR ${NO_DATABASE_LOG}`])
})

Deno.test(
  'membership skip, stale skip and no-device skip send nothing; a member gets the push',
  async () => {
    const rows = [
      row({ id: 'a0000000-0000-4000-8000-000000000001', is_member: false }),
      row({
        id: 'a0000000-0000-4000-8000-000000000002',
        type: 'nudge',
        target_kind: null,
        target_id: null,
        created_at: new Date(NOW - 61 * 60_000),
      }),
      row({ id: 'a0000000-0000-4000-8000-000000000003', subscriptions: [] }),
      row({
        id: 'a0000000-0000-4000-8000-000000000004',
        subscriptions: [sub('s-unknown', 'https://evil.example/push')],
      }),
      row({ id: 'a0000000-0000-4000-8000-000000000005', subscriptions: [sub('s1')] }),
    ]
    const db = fakeStore(rows)
    const push = fakeSender(() => 'ok')
    const response = await handlePushSend(request(SECRET), deps(db.store, push.sender))
    assertEquals(response.status, 200)
    assertEquals(await response.json(), { sent: 1, skipped: 4, retried: 0, gone: 0 })
    assertEquals(
      db.finished.map((f) => [f.id.slice(-1), f.outcome]),
      [
        ['1', 'skipped'],
        ['2', 'skipped'],
        ['3', 'skipped'],
        ['4', 'skipped'],
        ['5', 'sent'],
      ],
    )
    assertEquals(
      push.sent.map((s) => s.target.id),
      ['s1'],
    )
    assertEquals(db.deletedSubscriptions, [], 'an unknown host is ignored, not deleted')
  },
)

Deno.test(
  'a push goes to every known device with the type TTL; sent when one device takes it',
  async () => {
    const nudge = row({
      type: 'nudge',
      target_kind: null,
      target_id: null,
      subscriptions: [sub('s1'), sub('s2', 'https://web.push.apple.com/x')],
    })
    const db = fakeStore([
      nudge,
      row({ id: 'b0000000-0000-4000-8000-000000000001', subscriptions: [sub('s3')] }),
    ])
    const push = fakeSender((t) => (t.id === 's1' ? 'failed' : 'ok'))
    await handlePushSend(request(SECRET), deps(db.store, push.sender))
    assertEquals(
      push.sent.map((s) => [s.target.id, s.options.ttl, s.options.urgency]),
      [
        ['s1', 3600, 'high'],
        ['s2', 3600, 'high'],
        ['s3', 86400, 'normal'],
      ],
    )
    assertEquals(
      db.finished.map((f) => f.outcome),
      ['sent', 'sent'],
    )
  },
)

Deno.test(
  '404/410 delete the subscription; the row is sent if another device took it',
  async () => {
    const db = fakeStore([row({ subscriptions: [sub('gone-410'), sub('gone-404'), sub('ok')] })])
    const push = fakeSender((t) => (t.id.startsWith('gone') ? 'gone' : 'ok'))
    const response = await handlePushSend(request(SECRET), deps(db.store, push.sender))
    assertEquals(await response.json(), { sent: 1, skipped: 0, retried: 0, gone: 2 })
    assertEquals(db.finished[0], { id: row().id, outcome: 'sent', gone: ['gone-410', 'gone-404'] })
  },
)

Deno.test('every device gone: subscriptions deleted, row skipped (nothing to retry)', async () => {
  const db = fakeStore([row({ subscriptions: [sub('g1'), sub('g2')] })])
  const push = fakeSender(() => 'gone')
  await handlePushSend(request(SECRET), deps(db.store, push.sender))
  assertEquals(db.finished[0], { id: row().id, outcome: 'skipped', gone: ['g1', 'g2'] })
})

Deno.test(
  'retry to failed: a failing push returns to pending, waits for the next run, fails on the 3rd',
  async () => {
    const db = fakeStore([row({ subscriptions: [sub('s1')] })])
    const push = fakeSender(() => 'failed')
    const first = await handlePushSend(request(SECRET), deps(db.store, push.sender))
    assertEquals(await first.json(), { sent: 0, skipped: 0, retried: 1, gone: 0 })
    assertEquals(push.sent.length, 1, 'not retried within the same run')
    assertEquals([db.status.get(row().id), db.attempts.get(row().id)], ['pending', 1])
    await handlePushSend(request(SECRET), deps(db.store, push.sender))
    assertEquals([db.status.get(row().id), db.attempts.get(row().id)], ['pending', 2])
    await handlePushSend(request(SECRET), deps(db.store, push.sender))
    assertEquals([db.status.get(row().id), db.attempts.get(row().id)], ['failed', 3])
    const fourth = await handlePushSend(request(SECRET), deps(db.store, push.sender))
    assertEquals(await fourth.json(), { sent: 0, skipped: 0, retried: 0, gone: 0 })
    assertEquals(push.sent.length, 3)
  },
)

Deno.test('a sender that throws counts as a failure', async () => {
  const db = fakeStore([row()])
  const sender: Sender = { send: () => Promise.reject(new Error('boom')) }
  await handlePushSend(request(SECRET), deps(db.store, sender))
  assertEquals(db.finished[0].outcome, 'retry')
})

Deno.test('payload sent: the seven fields only, no caption, photo, url or reason', async () => {
  const db = fakeStore([
    row({
      params: { group_name: 'Hikers', caption: 'c', photo_path: 'p.webp', url: '/x', reason: 'r' },
    }),
  ])
  const push = fakeSender(() => 'ok')
  await handlePushSend(request(SECRET), deps(db.store, push.sender))
  const payload = JSON.parse(push.sent[0].payload)
  assertEquals(Object.keys(payload).sort(), [
    'group_id',
    'notification_id',
    'params',
    'target_id',
    'target_kind',
    'type',
    'week_start',
  ])
  assertEquals(payload.params, { group_name: 'Hikers' })
})

Deno.test('batches of 100 until none remain; stops claiming after the time budget', async () => {
  const many = Array.from({ length: 250 }, (_, i) =>
    row({ id: `c0000000-0000-4000-8000-${String(i).padStart(12, '0')}` }),
  )
  const db = fakeStore(many)
  const push = fakeSender(() => 'ok')
  const response = await handlePushSend(request(SECRET), deps(db.store, push.sender))
  assertEquals((await response.json()).sent, 250)
  assertEquals(db.claims(), 4, '100 + 100 + 50, then an empty claim')
  assert(BATCH_SIZE === 100)

  // The clock moves 7 s per claim: claims at +0, +7 and +14 s are inside the 20 s budget, the
  // check at +21 s is not. Each claimed batch is still finished.
  let clock = NOW
  const slow = fakeStore(
    Array.from({ length: 500 }, (_, i) =>
      row({ id: `d0000000-0000-4000-8000-${String(i).padStart(12, '0')}` }),
    ),
  )
  const timed: Store = {
    ...slow.store,
    claim: (limit, exclude) => {
      clock += 7_000
      return slow.store.claim(limit, exclude)
    },
  }
  const timedResponse = await handlePushSend(request(SECRET), {
    ...deps(timed, push.sender),
    now: () => clock,
    budgetMs: 20_000,
  })
  assertEquals(slow.claims(), 3)
  assertEquals((await timedResponse.json()).sent, 300)
  assertEquals(slow.finished.length, 300)
})

Deno.test('a failed finish is logged and the run goes on', async () => {
  const db = fakeStore([
    row({ id: 'e0000000-0000-4000-8000-000000000001' }),
    row({ id: 'e0000000-0000-4000-8000-000000000002' }),
  ])
  const logs: string[] = []
  const store: Store = {
    ...db.store,
    finish: (id, outcome, gone) =>
      id.endsWith('1') ? Promise.reject(new Error('db down')) : db.store.finish(id, outcome, gone),
  }
  const response = await handlePushSend(
    request(SECRET),
    deps(store, fakeSender(() => 'ok').sender, logs),
  )
  assertEquals(response.status, 200)
  assertEquals((await response.json()).sent, 1)
  assert(
    logs.some((l) => l.startsWith('ERROR push-send: row e0000000-0000-4000-8000-000000000001')),
  )
})

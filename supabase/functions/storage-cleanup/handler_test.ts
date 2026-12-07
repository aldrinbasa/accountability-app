import { assert, assertEquals } from '@std/assert'
import {
  CHUNK_SIZE,
  CLAIM_LIMIT,
  type Deps,
  deleteRows,
  handleStorageCleanup,
  isSafePath,
  NO_DATABASE_LOG,
  NO_STORAGE_LOG,
  SECRET_HEADER,
} from './handler.ts'
import type { RemoveResult, StorageClient } from './storage.ts'
import type { DeletionRow, Store } from './store.ts'

const SECRET = 'a'.repeat(64)
const WRONG = 'b'.repeat(64)
const NOW = Date.parse('2027-06-01T12:00:00Z')

function rowsFor(bucket: string, count: number, offset = 0): DeletionRow[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${bucket}-${offset + i}`,
    bucket,
    path: `g/${offset + i}/1080.webp`,
    attempts: 0,
    kind: 'object' as const,
    userId: null,
  }))
}

/** In-memory queue: claim takes due rows (leased afterwards), finish records the outcome. */
function fakeStore(rows: DeletionRow[]) {
  const due = new Set(rows.map((r) => r.id))
  const finished = new Map<string, string | null>()
  let claims = 0
  let secretChecks = 0
  const store: Store = {
    secretOk(secret) {
      secretChecks += 1
      return Promise.resolve(secret === SECRET)
    },
    claim(limit) {
      claims += 1
      const picked = rows.filter((r) => due.has(r.id)).slice(0, Math.min(limit, 200))
      for (const r of picked) due.delete(r.id)
      return Promise.resolve(picked)
    },
    finish(id, error) {
      finished.set(id, error)
      return Promise.resolve()
    },
    close: () => Promise.resolve(),
  }
  return { store, finished, claims: () => claims, secretChecks: () => secretChecks }
}

function fakeStorage(
  result: (bucket: string, paths: string[]) => RemoveResult = () => ({ ok: true }),
  userResult: (userId: string) => RemoveResult = () => ({ ok: true }),
) {
  const calls: { bucket: string; paths: string[] }[] = []
  const userCalls: string[] = []
  const storage: StorageClient = {
    remove(bucket, paths) {
      calls.push({ bucket, paths })
      return Promise.resolve(result(bucket, paths))
    },
    deleteUser(userId) {
      userCalls.push(userId)
      return Promise.resolve(userResult(userId))
    },
  }
  return { storage, calls, userCalls }
}

const USER = '11111111-2222-4333-8444-555555555555'

function authRow(id: string, userId: string | null = USER): DeletionRow {
  return { id, bucket: 'auth', path: userId ?? '', attempts: 0, kind: 'auth_user', userId }
}

function deps(store: Store | null, storage: StorageClient | null, logs: string[] = []): Deps {
  return {
    store,
    storage,
    now: () => NOW,
    log: (m) => logs.push(m),
    error: (m) => logs.push(`ERROR ${m}`),
  }
}

function request(secret?: string, method = 'POST'): Request {
  const headers = new Headers()
  if (secret !== undefined) headers.set(SECRET_HEADER, secret)
  return new Request('http://localhost/storage-cleanup', { method, headers })
}

Deno.test('secret check: missing header → 401, no database call, nothing deleted', async () => {
  const db = fakeStore(rowsFor('checkins', 1))
  const st = fakeStorage()
  const response = await handleStorageCleanup(request(), deps(db.store, st.storage))
  assertEquals(response.status, 401)
  assertEquals([db.secretChecks(), db.claims(), st.calls.length], [0, 0, 0])
})

Deno.test('secret check: malformed header → 401 without a database call', async () => {
  const db = fakeStore(rowsFor('checkins', 1))
  const st = fakeStorage()
  const response = await handleStorageCleanup(request('short'), deps(db.store, st.storage))
  assertEquals(response.status, 401)
  assertEquals([db.secretChecks(), db.claims(), st.calls.length], [0, 0, 0])
})

Deno.test('secret check: wrong secret → 401, nothing claimed or deleted', async () => {
  const db = fakeStore(rowsFor('checkins', 1))
  const st = fakeStorage()
  const response = await handleStorageCleanup(request(WRONG), deps(db.store, st.storage))
  assertEquals(response.status, 401)
  assertEquals([db.secretChecks(), db.claims(), st.calls.length], [1, 0, 0])
})

Deno.test('only POST', async () => {
  const db = fakeStore([])
  const response = await handleStorageCleanup(request(SECRET, 'GET'), deps(db.store, null))
  assertEquals(response.status, 405)
})

Deno.test('not configured: no database URL → 503 with one log line', async () => {
  const logs: string[] = []
  const response = await handleStorageCleanup(
    request(SECRET),
    deps(null, fakeStorage().storage, logs),
  )
  assertEquals(response.status, 503)
  assertEquals(logs, [`ERROR ${NO_DATABASE_LOG}`])
})

Deno.test(
  'not configured: no Storage key → 503 after the secret check, nothing claimed',
  async () => {
    const logs: string[] = []
    const db = fakeStore(rowsFor('checkins', 1))
    const response = await handleStorageCleanup(request(SECRET), deps(db.store, null, logs))
    assertEquals(response.status, 503)
    assertEquals(db.claims(), 0)
    assertEquals(logs, [`ERROR ${NO_STORAGE_LOG}`])
  },
)

Deno.test('valid request: claims up to 200, chunks of 100 per bucket, every row done', async () => {
  const rows = [...rowsFor('checkins', 250), ...rowsFor('avatars', 30)]
  const db = fakeStore(rows)
  const st = fakeStorage()
  const logs: string[] = []
  const response = await handleStorageCleanup(request(SECRET), deps(db.store, st.storage, logs))
  assertEquals(response.status, 200)
  assertEquals(await response.json(), { deleted: 280, failed: 0 })
  // Claims of 200: 200 checkins, then 50 checkins + 30 avatars, then an empty claim.
  assertEquals(db.claims(), 3)
  assertEquals(
    st.calls.map((c) => [c.bucket, c.paths.length]),
    [
      ['checkins', 100],
      ['checkins', 100],
      ['checkins', 50],
      ['avatars', 30],
    ],
  )
  assert(st.calls.every((c) => c.paths.length <= CHUNK_SIZE))
  assertEquals(db.finished.size, 280)
  assert([...db.finished.values()].every((e) => e === null))
  assertEquals(logs, ['storage-cleanup: deleted 280, failed 0'])
  assertEquals(CLAIM_LIMIT, 200)
})

Deno.test(
  'a failed chunk records its error on each of its rows; the other chunk is done',
  async () => {
    const rows = [...rowsFor('checkins', 2), ...rowsFor('avatars', 1)]
    const db = fakeStore(rows)
    const st = fakeStorage((bucket) =>
      bucket === 'avatars' ? { ok: false, error: 'Storage answered 500: boom' } : { ok: true },
    )
    const response = await handleStorageCleanup(request(SECRET), deps(db.store, st.storage))
    assertEquals(await response.json(), { deleted: 2, failed: 1 })
    assertEquals(db.finished.get('checkins-0'), null)
    assertEquals(db.finished.get('checkins-1'), null)
    assertEquals(db.finished.get('avatars-0'), 'Storage answered 500: boom')
  },
)

Deno.test('nothing due → 200 with zero counts, no Storage call', async () => {
  const db = fakeStore([])
  const st = fakeStorage()
  const response = await handleStorageCleanup(request(SECRET), deps(db.store, st.storage))
  assertEquals(await response.json(), { deleted: 0, failed: 0 })
  assertEquals(st.calls.length, 0)
})

Deno.test('the budget stops new claims', async () => {
  const db = fakeStore(rowsFor('checkins', 450))
  const st = fakeStorage()
  let t = NOW
  const response = await handleStorageCleanup(request(SECRET), {
    ...deps(db.store, st.storage),
    // Each call to now() moves the clock 15 s: the second claim is past the 20 s budget.
    now: () => (t += 15_000),
  })
  assertEquals(await response.json(), { deleted: 200, failed: 0 })
  assertEquals(db.claims(), 1)
})

Deno.test('a finish that throws is logged and the run goes on', async () => {
  const db = fakeStore(rowsFor('checkins', 2))
  const logs: string[] = []
  const store: Store = {
    ...db.store,
    finish: (id, error) =>
      id === 'checkins-0' ? Promise.reject(new Error('db down')) : db.store.finish(id, error),
  }
  const response = await handleStorageCleanup(
    request(SECRET),
    deps(store, fakeStorage().storage, logs),
  )
  assertEquals(await response.json(), { deleted: 1, failed: 0 })
  assert(logs.some((l) => l.startsWith('ERROR storage-cleanup: row checkins-0: could not record')))
})

Deno.test('rows outside the allowed buckets or with unsafe paths never reach Storage', async () => {
  const st = fakeStorage()
  const outcomes = await deleteRows(
    [
      { id: 'a', bucket: 'other', path: 'x/1.webp', attempts: 0, kind: 'object', userId: null },
      { id: 'b', bucket: 'checkins', path: '../secret', attempts: 0, kind: 'object', userId: null },
      { id: 'c', bucket: 'checkins', path: '/abs.webp', attempts: 0, kind: 'object', userId: null },
      {
        id: 'd',
        bucket: 'checkins',
        path: 'g/c/360.webp',
        attempts: 0,
        kind: 'object',
        userId: null,
      },
    ],
    st.storage,
  )
  assertEquals(outcomes.get('a'), 'bucket not allowed: other')
  assertEquals(outcomes.get('b'), 'unsafe path')
  assertEquals(outcomes.get('c'), 'unsafe path')
  assertEquals(outcomes.get('d'), null)
  assertEquals(st.calls, [{ bucket: 'checkins', paths: ['g/c/360.webp'] }])
})

Deno.test('isSafePath', () => {
  assert(isSafePath('g/c/1080.webp'))
  assert(!isSafePath(''))
  assert(!isSafePath('a//b'))
  assert(!isSafePath('a/./b'))
  assert(!isSafePath('a/b/'))
})

Deno.test(
  'auth_user row: the Auth user is deleted through the admin API, never Storage',
  async () => {
    const st = fakeStorage()
    const outcomes = await deleteRows([authRow('a1'), ...rowsFor('checkins', 1)], st.storage)
    assertEquals(st.userCalls, [USER])
    assertEquals(st.calls.length, 1)
    assertEquals(st.calls[0].bucket, 'checkins')
    assertEquals(outcomes.get('a1'), null)
  },
)

Deno.test(
  'auth_user row: a failed admin call is recorded as the error (retried later)',
  async () => {
    const st = fakeStorage(undefined, () => ({ ok: false, error: 'Auth answered 500: boom' }))
    const outcomes = await deleteRows([authRow('a1')], st.storage)
    assertEquals(outcomes.get('a1'), 'Auth answered 500: boom')
  },
)

Deno.test('auth_user row: a missing or malformed user id is never sent to Auth', async () => {
  const st = fakeStorage()
  const outcomes = await deleteRows([authRow('a1', null), authRow('a2', '../users')], st.storage)
  assertEquals(st.userCalls, [])
  assertEquals(outcomes.get('a1'), 'invalid user id')
  assertEquals(outcomes.get('a2'), 'invalid user id')
})

Deno.test('handler: an auth_user row is finished like an object row', async () => {
  const db = fakeStore([authRow('a1')])
  const st = fakeStorage()
  const response = await handleStorageCleanup(request(SECRET), deps(db.store, st.storage))
  assertEquals(response.status, 200)
  assertEquals(await response.json(), { deleted: 1, failed: 0 })
  assertEquals(db.finished.get('a1'), null)
})

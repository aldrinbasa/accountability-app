// storage-cleanup request handling (Story 7.1, AD-7, AD-16): secret check, then claim due
// storage_deletions rows and delete their objects through the Storage API, 100 paths per bucket
// per call. Story 7.2: an `auth_user` row (claimed only after that user's object rows are done)
// deletes the Auth user through the admin API. Dependencies are injected so Deno tests run it
// without a database or network.
import { ALLOWED_BUCKETS, type StorageClient } from './storage.ts'
import type { DeletionRow, Store } from './store.ts'

export const SECRET_HEADER = 'x-proofy-secret'
/** Rows per claim (AC: up to 200). */
export const CLAIM_LIMIT = 200
/** Paths per Storage call (AC: chunks of 100 per bucket). */
export const CHUNK_SIZE = 100
/** No new claim after this long; the batch in hand is still finished. */
export const BUDGET_MS = 20_000
/** The Vault secret's shape (64 hex characters, migration 20270102000000_storage_cleanup.sql). */
const SECRET_SHAPE = /^[0-9a-f]{64}$/
/** An Auth user id (a UUID); anything else is never sent to the admin API. */
const USER_ID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const NO_DATABASE_LOG = 'storage-cleanup: SUPABASE_DB_URL missing; nothing deleted'
export const NO_STORAGE_LOG =
  'storage-cleanup: SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY missing; nothing deleted'

export interface Deps {
  /** null when SUPABASE_DB_URL is missing. */
  store: Store | null
  /** null when SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is missing. */
  storage: StorageClient | null
  now: () => number
  log: (message: string) => void
  error: (message: string) => void
  budgetMs?: number
}

export interface Summary {
  deleted: number
  failed: number
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

export async function handleStorageCleanup(request: Request, deps: Deps): Promise<Response> {
  if (request.method !== 'POST') return json(405, { error: 'method_not_allowed' })
  const secret = request.headers.get(SECRET_HEADER) ?? ''
  // A request without a well-formed secret never reaches the database.
  if (!SECRET_SHAPE.test(secret)) return json(401, { error: 'unauthorized' })
  if (!deps.store) {
    deps.error(NO_DATABASE_LOG)
    return json(503, { error: 'not_configured' })
  }
  const store = deps.store
  if (!(await store.secretOk(secret))) return json(401, { error: 'unauthorized' })
  if (!deps.storage) {
    deps.error(NO_STORAGE_LOG)
    return json(503, { error: 'not_configured' })
  }
  const summary = await run(store, deps.storage, deps)
  deps.log(`storage-cleanup: deleted ${summary.deleted}, failed ${summary.failed}`)
  return json(200, summary)
}

async function run(store: Store, storage: StorageClient, deps: Deps): Promise<Summary> {
  const summary: Summary = { deleted: 0, failed: 0 }
  const started = deps.now()
  const budget = deps.budgetMs ?? BUDGET_MS
  while (deps.now() - started < budget) {
    const rows = await store.claim(CLAIM_LIMIT)
    if (rows.length === 0) break
    const outcomes = await deleteRows(rows, storage)
    for (const row of rows) {
      // `null` (gone) must survive: no `??` here.
      const error = outcomes.has(row.id) ? (outcomes.get(row.id) as string | null) : 'no outcome'
      try {
        await store.finish(row.id, error)
      } catch (failure) {
        // The row stays leased and is claimed again after 10 minutes.
        deps.error(`storage-cleanup: row ${row.id}: could not record: ${String(failure)}`)
        continue
      }
      if (error === null) summary.deleted += 1
      else summary.failed += 1
    }
  }
  return summary
}

/** True for a plain object name: no leading slash, no empty, `.` or `..` segment. */
export function isSafePath(path: string): boolean {
  if (path === '' || path.length > 1024) return false
  return path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..')
}

/**
 * Deletes the rows' objects, 100 paths per bucket per call, and the Auth user of each `auth_user`
 * row (one admin call each). Returns each row's outcome: null when its object or user is gone now
 * (deleted, or already gone), else the error. Rows for a bucket outside the allow-list or with an
 * unsafe path are never sent to Storage; an `auth_user` row without a UUID is never sent to Auth.
 */
export async function deleteRows(
  rows: DeletionRow[],
  storage: StorageClient,
): Promise<Map<string, string | null>> {
  const outcomes = new Map<string, string | null>()
  const byBucket = new Map<string, DeletionRow[]>()
  for (const row of rows) {
    if (row.kind === 'auth_user') {
      if (!row.userId || !USER_ID_SHAPE.test(row.userId)) {
        outcomes.set(row.id, 'invalid user id')
      } else {
        const result = await storage.deleteUser(row.userId)
        outcomes.set(row.id, result.ok ? null : result.error)
      }
    } else if (!ALLOWED_BUCKETS.has(row.bucket)) {
      outcomes.set(row.id, `bucket not allowed: ${row.bucket}`)
    } else if (!isSafePath(row.path)) {
      outcomes.set(row.id, 'unsafe path')
    } else {
      const list = byBucket.get(row.bucket) ?? []
      list.push(row)
      byBucket.set(row.bucket, list)
    }
  }
  for (const [bucket, list] of byBucket) {
    for (let start = 0; start < list.length; start += CHUNK_SIZE) {
      const chunk = list.slice(start, start + CHUNK_SIZE)
      const result = await storage.remove(
        bucket,
        chunk.map((row) => row.path),
      )
      for (const row of chunk) outcomes.set(row.id, result.ok ? null : result.error)
    }
  }
  return outcomes
}

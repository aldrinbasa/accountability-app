// push-send request handling (Story 6.3, AD-10): secret check, then claim pending notifications in
// batches and push each to its recipient's devices. Dependencies are injected so Deno tests run it
// without a database, keys or network.
import {
  buildPayload,
  type ClaimedRow,
  type DeviceResult,
  knownTargets,
  outcomeFrom,
  type RowOutcome,
  skipReason,
  ttlFor,
  urgencyFor,
} from './rules.ts'
import type { Sender } from './sender.ts'
import type { Store } from './store.ts'

export const SECRET_HEADER = 'x-proofy-secret'
/** Rows per claim (AC: up to 100). */
export const BATCH_SIZE = 100
/** No new claim after this long (AC: 20 s); the batch in hand is still finished. */
export const BUDGET_MS = 20_000
/** Rows in flight at once (each row goes to up to 10 devices in parallel). */
export const CONCURRENCY = 10
/** The Vault secret's shape (64 hex characters, migration 20261226000000_push_send.sql). */
const SECRET_SHAPE = /^[0-9a-f]{64}$/

export const NOT_CONFIGURED_LOG =
  'push-send: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY or VAPID_SUBJECT missing or malformed; nothing sent'
export const NO_DATABASE_LOG = 'push-send: SUPABASE_DB_URL missing; nothing sent'

export interface Deps {
  /** null when SUPABASE_DB_URL is missing. */
  store: Store | null
  /** null when the VAPID secrets are missing or malformed. */
  sender: Sender | null
  now: () => number
  log: (message: string) => void
  error: (message: string) => void
  budgetMs?: number
}

export interface Summary {
  sent: number
  skipped: number
  retried: number
  gone: number
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

export async function handlePushSend(request: Request, deps: Deps): Promise<Response> {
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
  if (!deps.sender) {
    deps.error(NOT_CONFIGURED_LOG)
    return json(503, { error: 'not_configured' })
  }
  const summary = await deliver(store, deps.sender, deps)
  deps.log(
    `push-send: sent ${summary.sent}, skipped ${summary.skipped}, retry ${summary.retried}, gone subscriptions ${summary.gone}`,
  )
  return json(200, summary)
}

async function deliver(store: Store, sender: Sender, deps: Deps): Promise<Summary> {
  const summary: Summary = { sent: 0, skipped: 0, retried: 0, gone: 0 }
  const started = deps.now()
  const budget = deps.budgetMs ?? BUDGET_MS
  // Rows this run handled: a retry goes back to pending and waits for the next run.
  const handled: string[] = []
  while (deps.now() - started < budget) {
    const rows = await store.claim(BATCH_SIZE, handled)
    if (rows.length === 0) break
    await runLimited(rows, CONCURRENCY, async (row) => {
      const { outcome, gone } = await processRow(row, sender, deps)
      try {
        await store.finish(row.id, outcome, gone)
      } catch (error) {
        // The row stays `sending` and is reclaimed after 5 minutes.
        deps.error(`push-send: row ${row.id}: could not record ${outcome}: ${String(error)}`)
        return
      }
      if (outcome === 'sent') summary.sent += 1
      else if (outcome === 'skipped') summary.skipped += 1
      else summary.retried += 1
      summary.gone += gone.length
    })
    handled.push(...rows.map((r) => r.id))
  }
  return summary
}

/** Decides and, when due, sends one claimed row. Never throws. */
export async function processRow(
  row: ClaimedRow,
  sender: Sender,
  deps: Pick<Deps, 'now' | 'log'>,
): Promise<{ outcome: RowOutcome; gone: string[] }> {
  const unknown = row.subscriptions.length - knownTargets(row).length
  if (unknown > 0) {
    deps.log(`push-send: row ${row.id}: ${unknown} subscription(s) on an unknown push host ignored`)
  }
  const reason = skipReason(row, deps.now())
  if (reason !== null) return { outcome: 'skipped', gone: [] }

  const targets = knownTargets(row)
  const payload = buildPayload(row)
  const options = { ttl: ttlFor(row.type), urgency: urgencyFor(row.type) }
  const results: DeviceResult[] = await Promise.all(
    targets.map((target) =>
      sender.send(target, payload, options).catch((): DeviceResult => 'failed'),
    ),
  )
  const gone = targets.filter((_, i) => results[i] === 'gone').map((t) => t.id)
  return { outcome: outcomeFrom(results), gone }
}

async function runLimited<T>(items: T[], limit: number, task: (item: T) => Promise<void>) {
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const item = items[next]
      next += 1
      await task(item)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
}

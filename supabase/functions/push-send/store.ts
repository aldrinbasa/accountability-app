// Database access for push-send (Story 6.3) over the function's direct connection
// (SUPABASE_DB_URL, provided to every hosted Edge Function). Only the private functions of
// migration 20261226000000_push_send.sql are called.
import postgres from 'postgres'
import type { ClaimedRow, PushTarget, RowOutcome } from './rules.ts'

export interface Store {
  /** True when the secret matches Vault's push_send_secret. */
  secretOk(secret: string): Promise<boolean>
  /** Claims up to `limit` rows, never one of `exclude`. */
  claim(limit: number, exclude: string[]): Promise<ClaimedRow[]>
  /** Records a claimed row's outcome and deletes its recipient's gone subscriptions. */
  finish(id: string, outcome: RowOutcome, gone: string[]): Promise<void>
  close(): Promise<void>
}

interface ClaimRecord {
  id: string
  user_id: string
  group_id: string
  type: string
  target_kind: string | null
  target_id: string | null
  week_start: string | null
  params: Record<string, unknown> | null
  created_at: Date
  push_attempts: number
  is_member: boolean
  subscriptions: PushTarget[] | null
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A uuid[] literal ("{a,b}"); anything that is not a uuid is dropped. */
export function uuidArrayLiteral(ids: string[]): string {
  return `{${ids.filter((id) => UUID.test(id)).join(',')}}`
}

export function createPostgresStore(databaseUrl: string): Store {
  // prepare: false works through the transaction pooler as well as a direct connection.
  const sql = postgres(databaseUrl, {
    max: 2,
    prepare: false,
    idle_timeout: 5,
    connect_timeout: 10,
  })
  return {
    async secretOk(secret) {
      const [row] = await sql<
        { ok: boolean }[]
      >`select private.push_send_secret_ok(${secret}::text) as ok`
      return row?.ok === true
    },
    async claim(limit, exclude) {
      const rows = await sql<ClaimRecord[]>`
        select id::text, user_id::text, group_id::text, type, target_kind, target_id::text,
               week_start::text, params, created_at, push_attempts, is_member, subscriptions
        from private.claim_push_batch(${limit}::int, ${uuidArrayLiteral(exclude)}::uuid[])`
      return rows.map((r) => ({
        ...r,
        params: r.params ?? {},
        created_at: new Date(r.created_at),
        subscriptions: r.subscriptions ?? [],
      }))
    },
    async finish(id, outcome, gone) {
      await sql`select private.finish_push(${id}::uuid, ${outcome}::text, ${uuidArrayLiteral(gone)}::uuid[])`
    },
    async close() {
      await sql.end({ timeout: 5 })
    },
  }
}

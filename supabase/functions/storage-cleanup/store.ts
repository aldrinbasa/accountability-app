// Database access for storage-cleanup (Story 7.1) over the function's direct connection
// (SUPABASE_DB_URL, provided to every hosted Edge Function). Only the private functions of
// migrations 20270102000000_storage_cleanup.sql and 20270103000000_delete_account.sql are called.
import postgres from 'postgres'

export interface DeletionRow {
  id: string
  bucket: string
  path: string
  attempts: number
  /** `object`: a Storage object. `auth_user` (Story 7.2): the Auth user `userId`, claimed last. */
  kind: 'object' | 'auth_user'
  userId: string | null
}

export interface Store {
  /** True when the secret matches Vault's storage_cleanup_secret. */
  secretOk(secret: string): Promise<boolean>
  /** Claims up to `limit` due rows (each leased for 10 minutes). */
  claim(limit: number): Promise<DeletionRow[]>
  /** null: done. Otherwise the error (one more attempt, backoff). */
  finish(id: string, error: string | null): Promise<void>
  close(): Promise<void>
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
      >`select private.storage_cleanup_secret_ok(${secret}::text) as ok`
      return row?.ok === true
    },
    async claim(limit) {
      return await sql<DeletionRow[]>`
        select id::text, bucket, path, attempts, kind, user_id::text as "userId"
        from private.claim_storage_deletions(${limit}::int)`
    },
    async finish(id, error) {
      await sql`select private.finish_storage_deletion(${id}::uuid, ${error}::text)`
    },
    async close() {
      await sql.end({ timeout: 5 })
    },
  }
}

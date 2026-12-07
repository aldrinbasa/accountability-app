// storage-cleanup Edge Function (Story 7.1). The tick pings it through pg_net
// (private.ping_storage_cleanup) when storage_deletions rows are due; it checks the
// x-proofy-secret header against Vault, then deletes the rows' objects through the Storage API.
// JWT verification is off (supabase/config.toml); the secret is the gate.
//
// SUPABASE_DB_URL, SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by the platform; no
// function secret is needed. Without them it answers 503 and logs one line; the rows stay queued.
import { handleStorageCleanup } from './handler.ts'
import { createStorageClient } from './storage.ts'
import { createPostgresStore } from './store.ts'

Deno.serve(async (request) => {
  const databaseUrl = Deno.env.get('SUPABASE_DB_URL')
  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  const store = databaseUrl ? createPostgresStore(databaseUrl) : null
  const storage = supabaseUrl && serviceKey ? createStorageClient(supabaseUrl, serviceKey) : null
  try {
    return await handleStorageCleanup(request, {
      store,
      storage,
      now: () => Date.now(),
      log: (message) => console.log(message),
      error: (message) => console.error(message),
    })
  } catch (error) {
    console.error(`storage-cleanup: failed: ${String(error)}`)
    return new Response(JSON.stringify({ error: 'internal' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    })
  } finally {
    await store?.close().catch(() => {})
  }
})

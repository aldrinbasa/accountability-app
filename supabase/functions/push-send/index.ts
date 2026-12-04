// push-send Edge Function (Story 6.3). The tick pings it through pg_net (private.ping_push_send)
// when notifications rows wait; it checks the x-proofy-secret header against Vault, then delivers
// the rows by Web Push. JWT verification is off (supabase/config.toml); the secret is the gate.
//
// Function secrets: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (mailto: or https:).
// SUPABASE_DB_URL is provided by the platform. Without the VAPID secrets it answers 503 and logs
// one line; the rows stay pending and in the in-app list.
import { handlePushSend } from './handler.ts'
import { createWebPushSender, importVapidConfig, type Sender } from './sender.ts'
import { createPostgresStore } from './store.ts'

// The sender is built from the current secrets and rebuilt when they change, so a warm instance
// picks up newly set keys without a cold start.
let cached: { key: string; sender: Promise<Sender | null> } | null = null

function currentSender(): Promise<Sender | null> {
  const publicKey = Deno.env.get('VAPID_PUBLIC_KEY')
  const privateKey = Deno.env.get('VAPID_PRIVATE_KEY')
  const subject = Deno.env.get('VAPID_SUBJECT')
  const key = JSON.stringify([publicKey, privateKey, subject])
  if (cached?.key !== key) {
    cached = {
      key,
      sender: importVapidConfig({ publicKey, privateKey, subject }).then((vapid) =>
        vapid ? createWebPushSender(vapid) : null,
      ),
    }
  }
  return cached.sender
}

Deno.serve(async (request) => {
  const databaseUrl = Deno.env.get('SUPABASE_DB_URL')
  const store = databaseUrl ? createPostgresStore(databaseUrl) : null
  try {
    return await handlePushSend(request, {
      store,
      sender: await currentSender(),
      now: () => Date.now(),
      log: (message) => console.log(message),
      error: (message) => console.error(message),
    })
  } catch (error) {
    console.error(`push-send: failed: ${String(error)}`)
    return new Response(JSON.stringify({ error: 'internal' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    })
  } finally {
    await store?.close().catch(() => {})
  }
})

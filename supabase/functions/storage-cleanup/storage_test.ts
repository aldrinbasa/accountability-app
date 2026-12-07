import { assertEquals, assertStringIncludes } from '@std/assert'
import { createStorageClient } from './storage.ts'

function stubFetch(respond: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = []
  const fetchFn = ((input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    calls.push({ url, init: init ?? {} })
    return Promise.resolve(respond(url, init ?? {}))
  }) as typeof fetch
  return { fetchFn, calls }
}

Deno.test('remove: one DELETE per call with the exact names and the service key', async () => {
  const stub = stubFetch(() => new Response('[{"name":"g/c/1080.webp"}]', { status: 200 }))
  const client = createStorageClient('https://ref.supabase.co/', 'service-key', stub.fetchFn)
  const result = await client.remove('checkins', ['g/c/1080.webp', 'g/c/360.webp'])
  assertEquals(result, { ok: true })
  assertEquals(stub.calls.length, 1)
  const [call] = stub.calls
  assertEquals(call.url, 'https://ref.supabase.co/storage/v1/object/checkins')
  assertEquals(call.init.method, 'DELETE')
  const headers = new Headers(call.init.headers)
  assertEquals(headers.get('apikey'), 'service-key')
  assertEquals(headers.get('authorization'), 'Bearer service-key')
  assertEquals(JSON.parse(String(call.init.body)), { prefixes: ['g/c/1080.webp', 'g/c/360.webp'] })
})

Deno.test(
  'already gone: an empty 200, or Storage "not found" (404, or 400 with statusCode 404)',
  async () => {
    const empty = createStorageClient(
      'https://ref.supabase.co',
      'k',
      stubFetch(() => new Response('[]')).fetchFn,
    )
    assertEquals(await empty.remove('avatars', ['u/v.webp']), { ok: true })
    for (const [status, body] of [
      [404, '{"statusCode":"404","error":"not_found","message":"Object not found"}'],
      [400, '{"statusCode":"404","error":"Bucket not found","message":"Bucket not found"}'],
    ] as const) {
      const client = createStorageClient(
        'https://ref.supabase.co',
        'k',
        stubFetch(() => new Response(body, { status })).fetchFn,
      )
      assertEquals(await client.remove('avatars', ['u/v.webp']), { ok: true })
    }
  },
)

Deno.test('a bare 404 (wrong URL, gateway) or a 400 for another reason is an error', async () => {
  for (const [status, body] of [
    [404, '<html>Not Found</html>'],
    [404, '{"message":"no Route matched with those values"}'],
    [400, '{"statusCode":"400","error":"InvalidRequest","message":"bad body"}'],
    [404, '{"statusCode":"404","error":"Tenant not found","message":"Tenant not found"}'],
  ] as const) {
    const client = createStorageClient(
      'https://ref.supabase.co',
      'k',
      stubFetch(() => new Response(body, { status })).fetchFn,
    )
    const result = await client.remove('checkins', ['g/c/1080.webp'])
    assertEquals(result.ok, false)
  }
})

Deno.test('a 5xx or 403 is an error with the status and body', async () => {
  for (const status of [500, 403, 429]) {
    const client = createStorageClient(
      'https://ref.supabase.co',
      'k',
      stubFetch(() => new Response('nope', { status })).fetchFn,
    )
    const result = await client.remove('checkins', ['g/c/1080.webp'])
    assertEquals(result.ok, false)
    if (!result.ok) assertEquals(result.error, `Storage answered ${status}: nope`)
  }
})

Deno.test('a network failure is an error, never done', async () => {
  const fetchFn = (() => Promise.reject(new TypeError('connection reset'))) as typeof fetch
  const client = createStorageClient('https://ref.supabase.co', 'k', fetchFn)
  const result = await client.remove('checkins', ['g/c/1080.webp'])
  assertEquals(result.ok, false)
  if (!result.ok) assertStringIncludes(result.error, 'connection reset')
})

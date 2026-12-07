import { assertEquals, assertStringIncludes } from '@std/assert'
import { createStorageClient, isUserNotFound } from './storage.ts'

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

const USER = '11111111-2222-4333-8444-555555555555'

Deno.test('deleteUser: one admin DELETE with the service key', async () => {
  const stub = stubFetch(() => new Response('{}', { status: 200 }))
  const client = createStorageClient('https://ref.supabase.co/', 'service-key', stub.fetchFn)
  assertEquals(await client.deleteUser(USER), { ok: true })
  assertEquals(stub.calls.length, 1)
  const [call] = stub.calls
  assertEquals(call.url, `https://ref.supabase.co/auth/v1/admin/users/${USER}`)
  assertEquals(call.init.method, 'DELETE')
  const headers = new Headers(call.init.headers)
  assertEquals(headers.get('apikey'), 'service-key')
  assertEquals(headers.get('authorization'), 'Bearer service-key')
})

Deno.test(
  'deleteUser: Auth "user not found" counts as gone; a bare 404 or a 500 is an error',
  async () => {
    const gone = stubFetch(
      () =>
        new Response('{"code":404,"error_code":"user_not_found","msg":"User not found"}', {
          status: 404,
        }),
    )
    assertEquals(await createStorageClient('https://r', 'k', gone.fetchFn).deleteUser(USER), {
      ok: true,
    })
    const bare = stubFetch(() => new Response('Not Found', { status: 404 }))
    const bareResult = await createStorageClient('https://r', 'k', bare.fetchFn).deleteUser(USER)
    assertEquals(bareResult.ok, false)
    const boom = stubFetch(() => new Response('{"msg":"boom"}', { status: 500 }))
    const boomResult = await createStorageClient('https://r', 'k', boom.fetchFn).deleteUser(USER)
    assertEquals(boomResult.ok, false)
    if (!boomResult.ok) assertStringIncludes(boomResult.error, 'Auth answered 500')
  },
)

Deno.test('deleteUser: a network failure is an error', async () => {
  const fetchFn = (() => Promise.reject(new Error('offline'))) as typeof fetch
  const result = await createStorageClient('https://r', 'k', fetchFn).deleteUser(USER)
  assertEquals(result.ok, false)
})

Deno.test('isUserNotFound: only 404 with the Auth wording', () => {
  assertEquals(isUserNotFound(404, '{"error_code":"user_not_found"}'), true)
  assertEquals(isUserNotFound(404, '{"msg":"User not found"}'), true)
  assertEquals(isUserNotFound(404, '{"msg":"Tenant not found"}'), false)
  assertEquals(isUserNotFound(400, '{"error_code":"user_not_found"}'), false)
  assertEquals(isUserNotFound(404, 'nope'), false)
})

// Storage API access for storage-cleanup (Story 7.1). Objects are deleted only through the Storage
// API (hosted Storage refuses deletes on storage.objects from SQL). `DELETE /object/{bucket}` with
// `{ prefixes }` deletes the objects whose names EQUAL those strings (no prefix matching) and
// answers 200 with the objects it deleted; a name that no longer exists is simply not in the reply.
// A missing bucket is reported as an error whose body says "not found" (HTTP 404, or 400 with
// `"statusCode":"404"`); only that counts as gone. A bare 404 (a wrong URL, a gateway) is an error.

/** The buckets this function may ever delete from. */
export const ALLOWED_BUCKETS: ReadonlySet<string> = new Set(['checkins', 'avatars'])
/** No single Storage call waits longer than this (a batch makes at most a few calls). */
export const STORAGE_TIMEOUT_MS = 10_000

/** `ok`: every path is gone now (deleted, or already gone). Otherwise the error for every path. */
export type RemoveResult = { ok: true } | { ok: false; error: string }

export interface StorageClient {
  remove(bucket: string, paths: string[]): Promise<RemoveResult>
  /**
   * Story 7.2: deletes an Auth user through the admin API (`DELETE /auth/v1/admin/users/{id}`).
   * `ok` also when the user is already gone (404 `user_not_found`).
   */
  deleteUser(userId: string): Promise<RemoveResult>
}

export function createStorageClient(
  supabaseUrl: string,
  serviceKey: string,
  fetchFn: typeof fetch = fetch,
): StorageClient {
  const base = supabaseUrl.replace(/\/+$/, '')
  return {
    async remove(bucket, paths) {
      let response: Response
      try {
        response = await fetchFn(`${base}/storage/v1/object/${encodeURIComponent(bucket)}`, {
          method: 'DELETE',
          headers: {
            apikey: serviceKey,
            Authorization: `Bearer ${serviceKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ prefixes: paths }),
          signal: AbortSignal.timeout(STORAGE_TIMEOUT_MS),
        })
      } catch (error) {
        return { ok: false, error: `Storage unreachable: ${String(error)}`.slice(0, 500) }
      }
      const text = await response.text().catch(() => '')
      if (response.ok || isNotFound(response.status, text)) return { ok: true }
      return { ok: false, error: `Storage answered ${response.status}: ${text}`.slice(0, 500) }
    },
    async deleteUser(userId) {
      let response: Response
      try {
        response = await fetchFn(`${base}/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
          method: 'DELETE',
          headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
          signal: AbortSignal.timeout(STORAGE_TIMEOUT_MS),
        })
      } catch (error) {
        return { ok: false, error: `Auth unreachable: ${String(error)}`.slice(0, 500) }
      }
      const text = await response.text().catch(() => '')
      if (response.ok || isUserNotFound(response.status, text)) return { ok: true }
      return { ok: false, error: `Auth answered ${response.status}: ${text}`.slice(0, 500) }
    },
  }
}

/** Auth's own "user not found" answer (the user is gone already). A bare 404 is an error. */
export function isUserNotFound(status: number, body: string): boolean {
  if (status !== 404) return false
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return false
  }
  if (typeof parsed !== 'object' || parsed === null) return false
  const record = parsed as Record<string, unknown>
  return record.error_code === 'user_not_found' || record.msg === 'User not found'
}

/** Storage's own "not found" answer (the bucket or object is not there, so it is gone). */
export function isNotFound(status: number, body: string): boolean {
  if (status !== 404 && status !== 400) return false
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return false
  }
  if (typeof parsed !== 'object' || parsed === null) return false
  const record = parsed as Record<string, unknown>
  if (String(record.statusCode ?? status) !== '404') return false
  // Only Storage's own wording: "Bucket not found", "Object not found" or the code "not_found".
  return [record.error, record.message].some(
    (value) =>
      typeof value === 'string' && /^(bucket not found|object not found|not_found)$/i.test(value),
  )
}

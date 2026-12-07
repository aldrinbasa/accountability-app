/**
 * Delete my account (Story 7.2, FR-3): the confirm Sheet's copy and gate, and how a member whose
 * account is gone reads everywhere ("Deleted member", no initial, no profile link).
 */

/** The name shown for anyone whose profile is gone (an anonymized locked row, a kept feed event). */
export const DELETED_MEMBER_NAME = 'Deleted member'

/**
 * Board and winner rows of a deleted member have no user id; the adapter gives them this prefix plus
 * a row index so lists keep stable keys and avatar fills. Never a real user id (those are UUIDs).
 */
export const DELETED_MEMBER_ID_PREFIX = 'deleted:'

export function deletedMemberId(index: number): string {
  return `${DELETED_MEMBER_ID_PREFIX}${index}`
}

export function isDeletedMemberId(id: string): boolean {
  return id.startsWith(DELETED_MEMBER_ID_PREFIX)
}

export const DELETE_ACCOUNT_COPY = {
  row: 'Delete account',
  title: 'Delete your account?',
  body: 'Your photos, plans and scores go for good. Admin roles pass to the longest-standing member.',
  fieldLabel: 'Type DELETE to confirm',
  fieldError: 'Type DELETE in capitals to delete your account.',
  confirmWord: 'DELETE',
  confirm: 'Delete account',
  deleting: 'Deleting…',
  offline: "You're offline. Deleting needs a signal.",
  failed: "Couldn't delete your account. Tap Retry.",
  retry: 'Retry',
  done: 'Account deleted.',
} as const

/** The coral button enables only when the field equals DELETE exactly (case-sensitive, trimmed). */
export function deleteGateOpen(typed: string): boolean {
  return typed.trim() === DELETE_ACCOUNT_COPY.confirmWord
}

/** "1 photo still waiting to send will be lost." / "3 photos …"; null with none waiting. */
export function outboxLossLine(count: number): string | null {
  if (count <= 0) return null
  return count === 1
    ? '1 photo still waiting to send will be lost.'
    : `${count} photos still waiting to send will be lost.`
}

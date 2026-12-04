import { useEffect, useState } from 'react'
import { useLocation } from 'react-router'
import { switchedToast } from '@/domain/feed'
import { getStoredFocusedGroup } from '@/data/focused-group'
import { showToast } from '@/ui/toast'
import { useFocusedGroup } from '@/features/group/use-focused-group'

/** One toast id, so a repeat replaces it instead of stacking. */
const SWITCHED_TOAST_ID = 'focus-switched'

/**
 * "Switched to {Group}." (Story 6.2, EXPERIENCE "One group in focus"): opening a push, a
 * notification row or a deep link focuses that item's group first and says so when the focus
 * changed. Armed with the focus held before and the group the link names; the shell checks it once
 * the URL carries that group and the groups have loaded.
 */
interface Pending {
  /** The focused group before the link was opened (null: none stored, e.g. after sign-in). */
  from: string | null
  /** The group the link names (`?g=`). */
  to: string
}

let pending: Pending | null = null

/** The `?g=` of an app path or search string, else null. */
export function groupOfLink(pathOrSearch: string): string | null {
  const query = pathOrSearch.includes('?') ? pathOrSearch.slice(pathOrSearch.indexOf('?')) : ''
  return new URLSearchParams(query).get('g')
}

/** Call right before opening a link into `groupId` from inside the app (a row tap, a push tap). */
export function armFocusSwitchNotice(groupId: string | null): void {
  pending = groupId ? { from: getStoredFocusedGroup(), to: groupId } : null
}

/** Tests only. */
export function resetFocusSwitchNotice(): void {
  pending = null
}

/**
 * Mounted once, in the shell. Its first render arms the notice for the URL the app opened on (a
 * cold start, a window a push opened, a shared deep link). Shows the toast once when the URL's
 * group is the resolved focus and differs from the focus held before; a link into a group the member
 * left (`paused`: the shell shows "You're not in {Group} anymore.") or one that did not move the
 * focus just disarms it.
 */
export function useFocusSwitchNotice(paused: boolean): void {
  const { group, groups } = useFocusedGroup()
  const { search } = useLocation()
  const urlId = new URLSearchParams(search).get('g')
  useState(() => armFocusSwitchNotice(urlId))

  const resolvedId = group?.id ?? null
  const groupName = group?.name ?? null
  useEffect(() => {
    if (pending === null || groups === undefined) return
    if (paused) {
      pending = null
      return
    }
    // The link's navigation has not landed yet (a row tap arms just before it navigates).
    if (urlId !== pending.to) return
    const { from, to } = pending
    pending = null
    if (resolvedId === to && from !== null && from !== to && groupName !== null) {
      showToast(switchedToast(groupName), { id: SWITCHED_TOAST_ID })
    }
  }, [groups, paused, urlId, resolvedId, groupName])
}

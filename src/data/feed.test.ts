import { describe, expect, it } from 'vitest'
import { createFeedRepository } from '@/data/feed'
import { createFakeBackend } from '@/test/fake-backend'
import { feedCheckinId, feedCheckins, feedEvent, feedRuling, feedVote } from '@/test/feed-items'

describe('feed repository', () => {
  it('pages 20 at a time by keyset, newest first, and stops at the end', async () => {
    const items = feedCheckins(25)
    const backend = createFakeBackend(undefined, { feed: { 'group-1': items } })
    const repository = createFeedRepository(backend)

    const first = await repository.page('group-1', null)
    expect(first.items.map((item) => item.id)).toEqual(items.slice(0, 20).map((item) => item.id))
    expect(first.nextCursor).toEqual({ sortAt: items[19]?.sortAt, itemId: items[19]?.id })
    expect(backend.listFeed).toHaveBeenLastCalledWith('group-1', { limit: 20 })

    const second = await repository.page('group-1', first.nextCursor)
    expect(second.items.map((item) => item.id)).toEqual(items.slice(20).map((item) => item.id))
    expect(second.nextCursor).toBeNull()
    expect(backend.listFeed).toHaveBeenLastCalledWith('group-1', {
      before: first.nextCursor,
      limit: 20,
    })
  })

  it('keeps paging past rows the adapter dropped (raw row count and cursor)', async () => {
    const backend = createFakeBackend()
    backend.listFeed = vi.fn(async () => ({
      items: [],
      rowCount: 20,
      newest: { sortAt: 'b', itemId: 'x' },
      oldest: { sortAt: 'a', itemId: 'y' },
    }))
    const page = await createFeedRepository(backend).page('group-1', null)
    expect(page.items).toEqual([])
    expect(page.nextCursor).toEqual({ sortAt: 'a', itemId: 'y' })
  })

  it('anchors on a check-in: up to 10 newer, the check-in, up to 20 older', async () => {
    const items = [...feedCheckins(40)]
    const anchor = items[15]
    if (!anchor) throw new Error('no anchor')
    const backend = createFakeBackend(undefined, { feed: { 'group-1': items } })
    const page = await createFeedRepository(backend).around('group-1', anchor.id)

    expect(page.anchorFound).toBe(true)
    expect(page.hasNewer).toBe(true)
    expect(page.items.map((item) => item.id)).toEqual(items.slice(5, 36).map((item) => item.id))
    expect(page.nextCursor).toEqual({ sortAt: items[35]?.sortAt, itemId: items[35]?.id })
  })

  it('anchored on the newest item: nothing newer, and the end of the wall', async () => {
    const items = [...feedCheckins(3), feedEvent()]
    const backend = createFakeBackend(undefined, { feed: { 'group-1': items } })
    const page = await createFeedRepository(backend).around('group-1', feedCheckinId(1))
    expect(page.hasNewer).toBe(false)
    expect(page.items.map((item) => item.id)).toEqual([
      feedCheckinId(1),
      feedCheckinId(2),
      feedCheckinId(3),
      'event-1',
    ])
    expect(page.nextCursor).toBeNull()
  })

  it('reports a gone, hidden or other-group check-in as not found', async () => {
    const backend = createFakeBackend(undefined, { feed: { 'group-1': feedCheckins(3) } })
    const page = await createFeedRepository(backend).around('group-1', feedCheckinId(99))
    expect(page).toEqual({ items: [], nextCursor: null, hasNewer: false, anchorFound: false })
    expect(backend.getFeedCheckin).toHaveBeenCalledWith('group-1', feedCheckinId(99))
    expect(backend.listFeed).not.toHaveBeenCalled()
  })

  it("anchors a check-in that didn't count on its ruling sticky (Story 6.6)", async () => {
    const ruling = feedRuling({
      checkinId: feedCheckinId(99),
      sortAt: '2026-11-19T23:58:30.000000+00:00',
    })
    const backend = createFakeBackend(undefined, {
      feed: { 'group-1': [...feedCheckins(4), ruling] },
    })
    const page = await createFeedRepository(backend).around('group-1', feedCheckinId(99))
    expect(backend.getFeedCheckin).toHaveBeenCalledWith('group-1', feedCheckinId(99))
    expect(backend.getFeedRuling).toHaveBeenCalledWith('group-1', feedCheckinId(99))
    expect(page.anchorFound).toBe(true)
    expect(page.anchorItemId).toBe(ruling.id)
    expect(page.items.map((item) => item.id)).toEqual([
      feedCheckinId(1),
      feedCheckinId(2),
      ruling.id,
      feedCheckinId(3),
      feedCheckinId(4),
    ])
  })

  it('anchors a visible check-in on itself without looking for a ruling', async () => {
    const backend = createFakeBackend(undefined, { feed: { 'group-1': feedCheckins(3) } })
    const page = await createFeedRepository(backend).around('group-1', feedCheckinId(2))
    expect(page.anchorItemId).toBe(feedCheckinId(2))
    expect(backend.getFeedRuling).not.toHaveBeenCalled()
  })

  it('treats a malformed id as not found without asking the backend', async () => {
    const backend = createFakeBackend(undefined, { feed: { 'group-1': feedCheckins(3) } })
    const page = await createFeedRepository(backend).around('group-1', 'not-a-uuid')
    expect(page.anchorFound).toBe(false)
    expect(backend.getFeedCheckin).not.toHaveBeenCalled()
    expect(backend.listFeed).not.toHaveBeenCalled()
  })

  it('anchors on a Vote card by its challenge id (Story 5.2)', async () => {
    const vote = feedVote({ sortAt: '2026-11-19T23:58:30.000000+00:00' })
    const backend = createFakeBackend(undefined, {
      feed: { 'group-1': [...feedCheckins(5), vote] },
    })
    const repository = createFeedRepository(backend)
    const page = await repository.around('group-1', vote.id, 'vote')
    expect(page.anchorFound).toBe(true)
    expect(backend.getFeedVote).toHaveBeenCalledWith('group-1', vote.id)
    expect(backend.getFeedCheckin).not.toHaveBeenCalled()
    expect(page.items.map((item) => item.id)).toEqual([
      feedCheckinId(1),
      feedCheckinId(2),
      vote.id,
      feedCheckinId(3),
      feedCheckinId(4),
      feedCheckinId(5),
    ])
    // A check-in id is never a vote.
    expect((await repository.around('group-1', feedCheckinId(1), 'vote')).anchorFound).toBe(false)
  })
})

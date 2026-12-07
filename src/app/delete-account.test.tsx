import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { BackendError } from '@/domain/error-codes'
import { listOutboxEntries, putOutboxEntry, type OutboxEntry } from '@/data/outbox-db'
import { dismissToast } from '@/ui/toast'
import { Toaster } from '@/ui/toaster'
import { createFakeBackend, renderRoutes, TEST_GROUP, TEST_USER } from '@/test/fake-backend'

function setOnline(online: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online })
  act(() => {
    window.dispatchEvent(new Event(online ? 'online' : 'offline'))
  })
}

function waitingEntry(id: string): OutboxEntry {
  return {
    id,
    userId: TEST_USER.id,
    groupId: TEST_GROUP.id,
    groupName: TEST_GROUP.name,
    commitmentId: 'c-gym',
    title: 'Gym',
    capturedAt: '2026-11-20T07:12:00.000Z',
    caption: null,
    firstQueuedAt: Date.now(),
    attempts: 0,
    rejection: null,
    photos: {
      1080: { bytes: new ArrayBuffer(4), type: 'image/webp' },
      360: { bytes: new ArrayBuffer(2), type: 'image/webp' },
    },
    uploaded: [],
    retryStreak: 0,
    nextAttemptAt: 0,
  }
}

afterEach(() => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true })
  // One toast shows at a time: a toast raised without a Toaster would hide the next test's.
  dismissToast()
})

async function openSheet(backend = createFakeBackend()) {
  const user = userEvent.setup()
  const result = renderRoutes(['/today', '/me/settings'], backend, { initialIndex: 1 })
  await screen.findByRole('heading', { level: 1, name: 'Settings' })
  const row = screen.getByRole('button', { name: 'Delete account' })
  await user.click(row)
  const sheet = await screen.findByRole('dialog', { name: 'Delete your account?' })
  return { ...result, user, backend, sheet, row }
}

function confirmButton(sheet: HTMLElement) {
  return within(sheet).getByRole('button', { name: 'Delete account' })
}

describe('Delete account (Story 7.2)', () => {
  it('the row opens the confirm Sheet with the story copy and a labeled DELETE field', async () => {
    const { sheet } = await openSheet()
    expect(
      within(sheet).getByText(
        'Your photos, plans and scores go for good. Admin roles pass to the longest-standing member.',
      ),
    ).toBeInTheDocument()
    expect(within(sheet).getByLabelText('Type DELETE to confirm')).toHaveFocus()
    expect(within(sheet).queryByText(/still waiting to send/)).not.toBeInTheDocument()
  })

  it('the button enables only for DELETE exactly (case-sensitive, trimmed)', async () => {
    const { user, sheet, backend } = await openSheet()
    const field = within(sheet).getByLabelText('Type DELETE to confirm')
    expect(confirmButton(sheet)).toHaveAttribute('aria-disabled', 'true')
    await user.type(field, 'delete')
    expect(confirmButton(sheet)).toHaveAttribute('aria-disabled', 'true')
    await user.click(confirmButton(sheet))
    expect(backend.deleteAccount).not.toHaveBeenCalled()
    expect(field).toHaveFocus()
    await user.clear(field)
    await user.type(field, '  DELETE ')
    expect(confirmButton(sheet)).not.toHaveAttribute('aria-disabled')
  })

  it('Esc closes the Sheet, deletes nothing and returns focus to the row', async () => {
    const { user, backend, row } = await openSheet()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(backend.deleteAccount).not.toHaveBeenCalled()
    await waitFor(() => expect(row).toHaveFocus())
  })

  it('warns about photos still waiting in the outbox', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    await putOutboxEntry(waitingEntry('k1'))
    const { sheet } = await openSheet()
    expect(
      await within(sheet).findByText('1 photo still waiting to send will be lost.'),
    ).toBeInTheDocument()
  })

  it('offline: Inline retry, the typed DELETE stays, nothing is deleted or cleared', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    await putOutboxEntry(waitingEntry('k2'))
    const { user, sheet, backend } = await openSheet()
    const field = within(sheet).getByLabelText('Type DELETE to confirm')
    await user.type(field, 'DELETE')
    await user.click(confirmButton(sheet))
    expect(
      await within(sheet).findByText("You're offline. Deleting needs a signal."),
    ).toBeInTheDocument()
    expect(field).toHaveValue('DELETE')
    expect(backend.deleteAccount).not.toHaveBeenCalled()
    expect(backend.signOut).not.toHaveBeenCalled()
    expect(await listOutboxEntries(TEST_USER.id)).toHaveLength(1)
  })

  it('a failed call: Inline retry with the online copy, then Retry succeeds', async () => {
    const backend = createFakeBackend()
    backend.deleteAccount = vi
      .fn()
      .mockRejectedValueOnce(new BackendError('unknown', 'boom'))
      .mockResolvedValueOnce(undefined)
    const { user, sheet } = await openSheet(backend)
    const field = within(sheet).getByLabelText('Type DELETE to confirm')
    await user.type(field, 'DELETE')
    await user.click(confirmButton(sheet))
    expect(
      await within(sheet).findByText("Couldn't delete your account. Tap Retry."),
    ).toBeInTheDocument()
    expect(field).toHaveValue('DELETE')
    expect(backend.signOut).not.toHaveBeenCalled()
    await user.click(within(sheet).getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(backend.signOut).toHaveBeenCalledWith({ scope: 'global' }))
  })

  it('success: deletes, clears the outbox, signs out globally and opens /signin with the toast', async () => {
    setOnline(true)
    render(<Toaster />)
    const { user, sheet, backend, router } = await openSheet()
    await putOutboxEntry(waitingEntry('k3'))
    await user.type(within(sheet).getByLabelText('Type DELETE to confirm'), 'DELETE')
    await user.click(confirmButton(sheet))
    await waitFor(() => expect(router.state.location.pathname).toBe('/signin'))
    expect(backend.deleteAccount).toHaveBeenCalledTimes(1)
    expect(backend.signOut).toHaveBeenCalledWith({ scope: 'global' })
    expect(await screen.findByText('Account deleted.')).toBeInTheDocument()
    expect(await listOutboxEntries(TEST_USER.id)).toEqual([])
  })
})

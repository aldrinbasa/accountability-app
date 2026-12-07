import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { dismissToast } from '@/ui/toast'
import { Toaster } from '@/ui/toaster'
import { BackendError } from '@/domain/error-codes'
import { Sheet } from '@/ui/sheet'
import { createFakeBackend, renderRoutes, TEST_GROUP, TEST_USER } from '@/test/fake-backend'
import { waitForGroupInUrl } from '@/test/router'

function setOnline(online: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online })
  act(() => {
    window.dispatchEvent(new Event(online ? 'online' : 'offline'))
  })
}

afterEach(() => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true })
  dismissToast()
})

async function openMe(backend = createFakeBackend(TEST_USER, { surveyDue: true })) {
  const user = userEvent.setup()
  const result = renderRoutes([`/me?g=${TEST_GROUP.id}`], backend)
  await screen.findByRole('heading', { level: 1, name: 'Me' })
  await waitForGroupInUrl(result.router, TEST_GROUP.id)
  return { ...result, user, backend }
}

describe('8-week survey on Me (Story 7.5)', () => {
  it('due and online: opens once with the heading focused and the options grouped by the question', async () => {
    const { backend } = await openMe()
    const sheet = await screen.findByRole('dialog', { name: 'Quick question' })
    await waitFor(() =>
      expect(within(sheet).getByRole('heading', { name: 'Quick question' })).toHaveFocus(),
    )
    const group = within(sheet).getByRole('group', {
      name: 'Since joining Proofy, do you do your thing more often than before?',
    })
    expect(
      within(group)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['More often', 'About the same', 'Less often'])
    expect(backend.getSurveyStatus).toHaveBeenCalledTimes(1)
  })

  it('picking an answer stores it, closes the Sheet, toasts and returns focus to the Me heading', async () => {
    render(<Toaster />)
    const { user, backend } = await openMe()
    const sheet = await screen.findByRole('dialog', { name: 'Quick question' })
    await user.click(within(sheet).getByRole('button', { name: 'More often' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(backend.answerSurvey).toHaveBeenCalledWith('more')
    expect(backend.answerSurvey).toHaveBeenCalledTimes(1)
    expect(await screen.findByText('Thanks. Noted.')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Me' })).toHaveFocus())
  })

  it.each([
    [
      'the close button',
      async (user: ReturnType<typeof userEvent.setup>, sheet: HTMLElement) => {
        await user.click(within(sheet).getByRole('button', { name: 'Close' }))
      },
    ],
    [
      'Esc',
      async (user: ReturnType<typeof userEvent.setup>) => {
        await user.keyboard('{Escape}')
      },
    ],
    [
      'the scrim',
      async () => {
        const scrim = document.querySelector('[data-sheet-scrim]')
        if (!scrim) throw new Error('no scrim')
        fireEvent.pointerDown(scrim)
        fireEvent.pointerUp(scrim)
        fireEvent.click(scrim)
      },
    ],
  ])('dismissing by %s records dismissed with no toast', async (_label, dismiss) => {
    render(<Toaster />)
    const { user, backend } = await openMe()
    const sheet = await screen.findByRole('dialog', { name: 'Quick question' })
    await dismiss(user, sheet)
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(backend.answerSurvey).toHaveBeenCalledWith('dismissed')
    expect(backend.answerSurvey).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Thanks. Noted.')).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Me' })).toHaveFocus())
  })

  it('a failed save: no toast, and the Sheet does not reopen on this visit', async () => {
    render(<Toaster />)
    const backend = createFakeBackend(TEST_USER, { surveyDue: true })
    vi.mocked(backend.answerSurvey).mockRejectedValue(new BackendError('network'))
    const { user } = await openMe(backend)
    const sheet = await screen.findByRole('dialog', { name: 'Quick question' })
    await user.click(within(sheet).getByRole('button', { name: 'Less often' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(backend.answerSurvey).toHaveBeenCalledWith('less'))
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    expect(screen.queryByText('Thanks. Noted.')).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Quick question' })).not.toBeInTheDocument()
  })

  it('another sheet already open: the survey waits and the other sheet stays', async () => {
    render(
      <Sheet open onOpenChange={() => {}} title="Other sheet">
        <p>busy</p>
      </Sheet>,
    )
    await screen.findByRole('dialog', { name: 'Other sheet' })
    const backend = createFakeBackend(TEST_USER, { surveyDue: true })
    renderRoutes([`/me?g=${TEST_GROUP.id}`], backend)
    await waitFor(() => expect(backend.getSurveyStatus).toHaveBeenCalled())
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    expect(screen.queryByRole('dialog', { name: 'Quick question', hidden: true })).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Other sheet' })).toBeInTheDocument()
    expect(backend.answerSurvey).not.toHaveBeenCalled()
  })

  it('not due: no Sheet', async () => {
    const backend = createFakeBackend()
    await openMe(backend)
    await waitFor(() => expect(backend.getSurveyStatus).toHaveBeenCalled())
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('offline: not asked and no Sheet; back online it asks and opens', async () => {
    setOnline(false)
    const backend = createFakeBackend(TEST_USER, { surveyDue: true })
    await openMe(backend)
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    expect(backend.getSurveyStatus).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    setOnline(true)
    expect(await screen.findByRole('dialog', { name: 'Quick question' })).toBeInTheDocument()
  })
})

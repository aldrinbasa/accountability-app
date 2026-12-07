import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { BackendError } from '@/domain/error-codes'
import type { MyPlanItem } from '@/domain/my-plan'
import type { TaskDetails } from '@/domain/plan'
import type { MyReminder } from '@/domain/reminders'
import { createFakeBackend, renderRoutes, TEST_COMMITMENT, TEST_GROUP } from '@/test/fake-backend'
import { createFakePush } from '@/test/fake-push'
import { waitForGroupInUrl } from '@/test/router'

const toast = vi.hoisted(() => ({ showToast: vi.fn(), dismissToast: vi.fn() }))
vi.mock('@/ui/toast', () => toast)

const LOAD_FAILED = "Couldn't load your reminders. Tap Reload."

const GYM_REMINDER: MyReminder = {
  reminderId: 'r-1',
  groupId: TEST_GROUP.id,
  groupName: TEST_GROUP.name,
  commitmentId: TEST_COMMITMENT.commitmentId,
  kind: 'commitment',
  presetKey: 'gym',
  title: 'Gym',
  localTime: '07:00',
}

const TASK: TaskDetails = {
  commitmentId: 'task-1',
  groupId: TEST_GROUP.id,
  presetKey: 'groceries',
  customName: null,
  name: 'Grocery run',
  deadline: '2026-11-20',
  canDelete: true,
  canRename: true,
}

beforeEach(() => toast.showToast.mockClear())

// Several adds per test, each awaiting a render and a focus move: room for a loaded CI runner.
vi.setConfig({ testTimeout: 20_000 })

async function openAdd(backend = createFakeBackend(), push = createFakePush({ state: 'granted' })) {
  const user = userEvent.setup()
  const result = renderRoutes(['/today'], backend, { push })
  await user.click(await screen.findByRole('button', { name: 'Add a habit or task' }))
  const dialog = await screen.findByRole('dialog', { name: 'Add a habit or task' })
  await within(dialog).findByRole('radio', { name: 'Run' })
  return { ...result, user, dialog, push }
}

/** The visible form's Reminders field (add mode keeps the other kind's form mounted, hidden). */
function field(dialog: HTMLElement) {
  const fields = within(dialog)
    .getAllByText('Reminders')
    .map((label) => label.closest('[data-component="reminders-field"]') as HTMLElement)
    .filter((node) => node.closest('[hidden]') === null)
  const [first] = fields
  if (!first) throw new Error('no visible Reminders field')
  return first
}

async function addTime(
  user: ReturnType<typeof userEvent.setup>,
  dialog: HTMLElement,
  time: string,
) {
  const count = within(field(dialog)).queryAllByLabelText(/^Reminder \d+$/).length
  await user.click(within(field(dialog)).getByRole('button', { name: 'Add a reminder' }))
  // Wait for the new row itself, then for the focus to land on it: both follow a render, and a
  // node read before that render can be stale on a loaded CI runner.
  let input: HTMLInputElement | undefined
  await waitFor(
    () => {
      const inputs = within(field(dialog)).getAllByLabelText(/^Reminder \d+$/)
      expect(inputs).toHaveLength(count + 1)
      input = inputs[inputs.length - 1] as HTMLInputElement
      expect(input).toHaveFocus()
    },
    { timeout: 5_000 },
  )
  if (!input) throw new Error('no new Reminder field')
  fireEvent.change(input, { target: { value: time } })
  return input
}

describe('Reminders field (Plan sheet, add)', () => {
  it('notes follow the schedule type and the target, and the task deadline', async () => {
    const { user, dialog } = await openAdd()
    expect(within(field(dialog)).getByText('Fires on your days')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('radio', { name: 'Times per week' }))
    expect(
      within(field(dialog)).getByText("Fires on days you haven't checked in, until you hit 3"),
    ).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'More' }))
    expect(
      within(field(dialog)).getByText("Fires on days you haven't checked in, until you hit 4"),
    ).toBeInTheDocument()
    await user.click(within(dialog).getByRole('radio', { name: 'Task' }))
    // The deadline defaults to Sunday (the preview's week end).
    expect(within(field(dialog)).getByText('Fires daily until done or Sun')).toBeInTheDocument()
    await user.click(
      within(field(dialog).closest('form') as HTMLElement).getByRole('radio', { name: 'Friday' }),
    )
    expect(within(field(dialog)).getByText('Fires daily until done or Fri')).toBeInTheDocument()
  })

  it('adds and removes Time fields; the remove button names the time; Save sends the habit, then its times', async () => {
    const { user, dialog, backend } = await openAdd()
    await user.click(within(dialog).getByRole('radio', { name: 'Run' }))
    await user.click(within(dialog).getByRole('button', { name: 'Monday' }))
    await addTime(user, dialog, '18:30')
    await addTime(user, dialog, '07:00')
    await addTime(user, dialog, '12:00')
    const reminders = field(dialog)
    await user.click(within(reminders).getByRole('button', { name: 'Remove reminder 12:00' }))
    expect(within(reminders).getByRole('button', { name: 'Add a reminder' })).toHaveFocus()
    expect(within(reminders).getAllByLabelText(/^Reminder \d+$/)).toHaveLength(2)

    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    expect(backend.addCommitment).toHaveBeenCalledTimes(1)
    expect(backend.setReminders).toHaveBeenCalledWith('commitment-1', ['07:00', '18:30'])
    expect(vi.mocked(backend.addCommitment).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(backend.setReminders).mock.invocationCallOrder[0] ?? 0,
    )
    expect(toast.showToast).toHaveBeenCalledTimes(1)
  })

  it('no reminder: Save never calls set_reminders', async () => {
    const { user, dialog, backend } = await openAdd()
    await user.click(within(dialog).getByRole('radio', { name: 'Run' }))
    await user.click(within(dialog).getByRole('button', { name: 'Monday' }))
    await user.click(within(field(dialog)).getByRole('button', { name: 'Add a reminder' }))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    expect(backend.setReminders).not.toHaveBeenCalled()
  })

  it('a failed reminders save keeps every input; Retry sends only the reminders, then closes', async () => {
    const backend = createFakeBackend()
    vi.mocked(backend.setReminders).mockRejectedValueOnce(new BackendError('unknown'))
    const { user, dialog } = await openAdd(backend)
    await user.click(within(dialog).getByRole('radio', { name: 'Run' }))
    await user.click(within(dialog).getByRole('button', { name: 'Monday' }))
    const input = await addTime(user, dialog, '07:00')
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(
      await within(dialog).findByText("Run is saved, but its reminders aren't. Tap Retry."),
    ).toBeInTheDocument()
    expect(input).toHaveValue('07:00')
    expect(within(dialog).getByRole('button', { name: 'Monday, selected' })).toBeInTheDocument()
    // The habit exists: its toast showed when it saved.
    expect(toast.showToast).toHaveBeenCalledTimes(1)

    // The habit's fields are saved: inert, and Save has focus.
    expect(
      within(dialog).getByRole('radiogroup', { name: 'Activity' }).closest('[inert]'),
    ).not.toBeNull()
    expect(within(dialog).getByRole('button', { name: 'Save' })).toHaveFocus()

    await user.click(within(dialog).getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    expect(backend.addCommitment).toHaveBeenCalledTimes(1)
    expect(backend.setReminders).toHaveBeenCalledTimes(2)
    expect(toast.showToast).toHaveBeenCalledTimes(1)
  })

  it('more than 10 reminders (rate_limited) shows the Field error under Reminders (Story 7.3)', async () => {
    const backend = createFakeBackend()
    vi.mocked(backend.setReminders).mockRejectedValueOnce(new BackendError('rate_limited'))
    const { user, dialog } = await openAdd(backend)
    await user.click(within(dialog).getByRole('radio', { name: 'Run' }))
    await user.click(within(dialog).getByRole('button', { name: 'Monday' }))
    const input = await addTime(user, dialog, '07:00')
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    const error = await within(field(dialog)).findByRole('alert')
    expect(error).toHaveTextContent('10 reminders is the max for one habit.')
    expect(input.getAttribute('aria-describedby')).toContain(error.id)
    expect(within(dialog).queryByText(/reminders aren't/)).not.toBeInTheDocument()

    // Editing the reminders clears it.
    fireEvent.change(input, { target: { value: '08:00' } })
    await waitFor(() => expect(within(field(dialog)).queryByRole('alert')).not.toBeInTheDocument())
  })

  it('after a failed reminders save, a changed time and Save send only the reminders', async () => {
    const backend = createFakeBackend()
    vi.mocked(backend.setReminders).mockRejectedValueOnce(new BackendError('unknown'))
    const { user, dialog } = await openAdd(backend)
    await user.click(within(dialog).getByRole('radio', { name: 'Run' }))
    await user.click(within(dialog).getByRole('button', { name: 'Monday' }))
    const input = await addTime(user, dialog, '07:00')
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await within(dialog).findByText("Run is saved, but its reminders aren't. Tap Retry.")
    fireEvent.change(input, { target: { value: '08:00' } })
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    expect(backend.addCommitment).toHaveBeenCalledTimes(1)
    expect(backend.setReminders).toHaveBeenLastCalledWith('commitment-1', ['08:00'])
  })

  it('a task whose reminders failed: the line says it saved; Retry sends only the reminders', async () => {
    const backend = createFakeBackend()
    vi.mocked(backend.setReminders).mockRejectedValueOnce(new BackendError('unknown'))
    const { user, dialog } = await openAdd(backend)
    await user.click(within(dialog).getByRole('radio', { name: 'Task' }))
    const form = field(dialog).closest('form') as HTMLElement
    await user.click(within(form).getAllByRole('radio', { name: 'Groceries' })[0] as HTMLElement)
    await user.type(within(form).getByRole('textbox', { name: 'Name' }), 'Grocery run')
    await addTime(user, dialog, '09:00')
    await user.click(within(form).getByRole('button', { name: 'Save' }))
    expect(
      await within(form).findByText("Grocery run is saved, but its reminders aren't. Tap Retry."),
    ).toBeInTheDocument()
    expect(toast.showToast).toHaveBeenCalledWith('Grocery run added · counts this week.')
    await user.click(within(form).getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    expect(backend.addTask).toHaveBeenCalledTimes(1)
    expect(backend.setReminders).toHaveBeenCalledTimes(2)
    expect(toast.showToast).toHaveBeenCalledTimes(1)
  })

  it('a task: add_task, then its times', async () => {
    const { user, dialog, backend } = await openAdd()
    await user.click(within(dialog).getByRole('radio', { name: 'Task' }))
    const form = field(dialog).closest('form') as HTMLElement
    await user.click(within(form).getAllByRole('radio', { name: 'Groceries' })[0] as HTMLElement)
    await user.type(within(form).getByRole('textbox', { name: 'Name' }), 'Grocery run')
    await addTime(user, dialog, '09:00')
    await user.click(within(form).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    expect(backend.setReminders).toHaveBeenCalledWith('commitment-1', ['09:00'])
  })
})

describe('First reminder: the push ask', () => {
  it('push undecided and no reminder anywhere yet: the Sticky asks inside the sheet; Save works whatever the answer', async () => {
    const push = createFakePush({ state: 'default' })
    const { user, dialog, backend } = await openAdd(createFakeBackend(), push)
    await user.click(within(dialog).getByRole('radio', { name: 'Run' }))
    await user.click(within(dialog).getByRole('button', { name: 'Monday' }))
    await addTime(user, dialog, '07:00')
    const ask = await within(dialog).findByRole('region', { name: 'NOTIFICATIONS' })
    expect(push.requestPermission).not.toHaveBeenCalled()
    await user.click(within(ask).getByRole('button', { name: 'Not now' }))
    expect(within(dialog).queryByRole('region', { name: 'NOTIFICATIONS' })).not.toBeInTheDocument()
    // A second value asks nothing again.
    await addTime(user, dialog, '18:00')
    expect(within(dialog).queryByRole('region', { name: 'NOTIFICATIONS' })).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    expect(backend.setReminders).toHaveBeenCalledWith('commitment-1', ['07:00', '18:00'])
  })

  it('the Sticky leaves focus on the Time field it opened from and announces itself instead (Epic 6 retro F8)', async () => {
    const push = createFakePush({ state: 'default' })
    const { user, dialog } = await openAdd(createFakeBackend(), push)
    const input = await addTime(user, dialog, '07:00')
    const ask = await within(dialog).findByRole('region', { name: 'NOTIFICATIONS' })
    // The iOS picker stays open: the field keeps focus, the Sticky does not take it.
    expect(input).toHaveFocus()
    expect(ask).not.toHaveFocus()
    // A screen reader still hears the ask, through a polite live region.
    // (filled a moment after the region appears, so the region is not new when its text lands).
    const status = within(ask).getByRole('status')
    expect(status).toBeEmptyDOMElement()
    await waitFor(() =>
      expect(status).toHaveTextContent(
        'NOTIFICATIONS. Want a ping for your reminders, votes and results? Misses never get pushed to anyone.',
      ),
    )
    // "Not now" while focus is still on the field: focus stays there, nothing refocuses it.
    within(ask).getByRole('button', { name: 'Not now' }).click()
    await waitFor(() =>
      expect(
        within(dialog).queryByRole('region', { name: 'NOTIFICATIONS' }),
      ).not.toBeInTheDocument(),
    )
    expect(input).toHaveFocus()
    expect(input).toHaveValue('07:00')
  })

  it('a member who moved into the Sticky gets focus back on the field when it closes', async () => {
    const push = createFakePush({ state: 'default' })
    const { user, dialog } = await openAdd(createFakeBackend(), push)
    const input = await addTime(user, dialog, '07:00')
    const ask = await within(dialog).findByRole('region', { name: 'NOTIFICATIONS' })
    await user.click(within(ask).getByRole('button', { name: 'Not now' }))
    expect(within(dialog).queryByRole('region', { name: 'NOTIFICATIONS' })).not.toBeInTheDocument()
    await waitFor(() => expect(input).toHaveFocus())
  })

  it('needs_install (a Safari tab): the install banner copy shows instead', async () => {
    const push = createFakePush({ state: 'needs_install' })
    const { user, dialog } = await openAdd(createFakeBackend(), push)
    await addTime(user, dialog, '07:00')
    expect(
      await within(dialog).findByText('Reminders need Proofy on your home screen.'),
    ).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Show me how' })).toBeInTheDocument()
  })

  it('the list still loading counts as no reminder yet: the Sticky asks', async () => {
    const backend = createFakeBackend()
    vi.mocked(backend.listMyReminders).mockReturnValue(new Promise(() => {}))
    const { user, dialog } = await openAdd(backend, createFakePush({ state: 'default' }))
    await addTime(user, dialog, '07:00')
    expect(await within(dialog).findByRole('region', { name: 'NOTIFICATIONS' })).toBeInTheDocument()
  })

  it('no ask once the member has a reminder somewhere, or when push is already on', async () => {
    const first = await openAdd(
      createFakeBackend(undefined, { reminders: [GYM_REMINDER] }),
      createFakePush({ state: 'default' }),
    )
    await waitFor(() => expect(first.queryClient.getQueryData(['reminders', 'me'])).toBeDefined())
    await addTime(first.user, first.dialog, '07:00')
    expect(
      within(first.dialog).queryByRole('region', { name: 'NOTIFICATIONS' }),
    ).not.toBeInTheDocument()
    first.unmount()

    const second = await openAdd(createFakeBackend(), createFakePush({ state: 'granted' }))
    await addTime(second.user, second.dialog, '07:00')
    expect(
      within(second.dialog).queryByRole('region', { name: 'NOTIFICATIONS' }),
    ).not.toBeInTheDocument()
  })
})

describe('Reminders field (edit)', () => {
  it('a habit shows its saved times; changing only the times calls set_reminders alone', async () => {
    const user = userEvent.setup()
    const backend = createFakeBackend(undefined, {
      commitments: [TEST_COMMITMENT],
      reminders: [GYM_REMINDER],
    })
    renderRoutes([`/me/plan/c-gym?g=${TEST_GROUP.id}`], backend)
    const dialog = await screen.findByRole('dialog', { name: 'Edit habit' })
    const reminders = await within(dialog).findByRole('group', { name: 'Reminders' })
    expect(within(reminders).getByLabelText('Reminder 1')).toHaveValue('07:00')
    expect(
      within(dialog).getByText("Fires on days you haven't checked in, until you hit 3"),
    ).toBeInTheDocument()
    await user.click(within(reminders).getByRole('button', { name: 'Remove reminder 07:00' }))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    expect(backend.updateCommitment).not.toHaveBeenCalled()
    expect(backend.setReminders).toHaveBeenCalledWith('c-gym', [])
    expect(toast.showToast).not.toHaveBeenCalled()
  })

  it('a schedule change and new times: update_commitment, then set_reminders, with the change toast', async () => {
    const user = userEvent.setup()
    const backend = createFakeBackend(undefined, { commitments: [TEST_COMMITMENT] })
    renderRoutes([`/me/plan/c-gym?g=${TEST_GROUP.id}`], backend)
    const dialog = await screen.findByRole('dialog', { name: 'Edit habit' })
    await within(dialog).findByRole('group', { name: 'Reminders' })
    await user.click(within(dialog).getByRole('button', { name: 'More' }))
    await addTime(user, dialog, '06:15')
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    expect(backend.updateCommitment).toHaveBeenCalledTimes(1)
    expect(backend.setReminders).toHaveBeenCalledWith('c-gym', ['06:15'])
    expect(toast.showToast).toHaveBeenCalledWith('Gym changes to 4 times per week from Mon 23 Nov.')
  })

  it('a task: its times next to the name; the deadline note', async () => {
    const user = userEvent.setup()
    const backend = createFakeBackend(undefined, { tasks: [TASK] })
    renderRoutes([`/me/plan/task-1?g=${TEST_GROUP.id}&kind=task&focus=reminders`], backend)
    const dialog = await screen.findByRole('dialog', { name: 'Edit task' })
    const reminders = await within(dialog).findByRole('group', { name: 'Reminders' })
    expect(within(dialog).getByText('Fires daily until done or Fri')).toBeInTheDocument()
    // Opened from My reminders: the field has focus.
    await waitFor(() =>
      expect(within(reminders).getByRole('button', { name: 'Add a reminder' })).toHaveFocus(),
    )
    await addTime(user, dialog, '20:00')
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    expect(backend.renameTask).not.toHaveBeenCalled()
    expect(backend.setReminders).toHaveBeenCalledWith('task-1', ['20:00'])
  })

  it('a task whose session ended has no Reminders field', async () => {
    const backend = createFakeBackend(undefined, { tasks: [{ ...TASK, canRename: false }] })
    renderRoutes([`/me/plan/task-1?g=${TEST_GROUP.id}&kind=task`], backend)
    const dialog = await screen.findByRole('dialog', { name: 'Edit task' })
    await within(dialog).findByText('Grocery run')
    expect(within(dialog).queryByText('Reminders')).not.toBeInTheDocument()
  })
})

describe('Reminders field (edit): failures', () => {
  it('habit: schedule saved, reminders failed: inputs kept, toast once; Retry calls set_reminders only', async () => {
    const user = userEvent.setup()
    const backend = createFakeBackend(undefined, { commitments: [TEST_COMMITMENT] })
    vi.mocked(backend.setReminders).mockRejectedValueOnce(new BackendError('unknown'))
    renderRoutes([`/me/plan/c-gym?g=${TEST_GROUP.id}`], backend)
    const dialog = await screen.findByRole('dialog', { name: 'Edit habit' })
    await within(dialog).findByRole('group', { name: 'Reminders' })
    await user.click(within(dialog).getByRole('button', { name: 'More' }))
    const input = await addTime(user, dialog, '06:15')
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(
      await within(dialog).findByText("Gym is saved, but its reminders aren't. Tap Retry."),
    ).toBeInTheDocument()
    expect(input).toHaveValue('06:15')
    expect(within(dialog).getByRole('group', { name: 'Times per week' })).toHaveTextContent(
      '4 times per week',
    )
    expect(toast.showToast).toHaveBeenCalledTimes(1)
    await user.click(within(dialog).getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    expect(backend.updateCommitment).toHaveBeenCalledTimes(1)
    expect(backend.setReminders).toHaveBeenCalledTimes(2)
    expect(toast.showToast).toHaveBeenCalledTimes(1)
  })

  it('habit: after a saved change, setting the schedule back sends it again', async () => {
    const user = userEvent.setup()
    const backend = createFakeBackend(undefined, { commitments: [TEST_COMMITMENT] })
    vi.mocked(backend.setReminders).mockRejectedValueOnce(new BackendError('unknown'))
    renderRoutes([`/me/plan/c-gym?g=${TEST_GROUP.id}`], backend)
    const dialog = await screen.findByRole('dialog', { name: 'Edit habit' })
    await within(dialog).findByRole('group', { name: 'Reminders' })
    await user.click(within(dialog).getByRole('button', { name: 'More' }))
    await addTime(user, dialog, '06:15')
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await within(dialog).findByText("Gym is saved, but its reminders aren't. Tap Retry.")
    await user.click(within(dialog).getByRole('button', { name: 'Fewer' }))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    expect(backend.updateCommitment).toHaveBeenCalledTimes(2)
    expect(vi.mocked(backend.updateCommitment).mock.calls[1]?.[0]).toMatchObject({ target: 3 })
  })

  it('task: renamed, reminders failed; Retry calls set_reminders only', async () => {
    const user = userEvent.setup()
    const backend = createFakeBackend(undefined, { tasks: [TASK] })
    vi.mocked(backend.setReminders).mockRejectedValueOnce(new BackendError('unknown'))
    renderRoutes([`/me/plan/task-1?g=${TEST_GROUP.id}&kind=task`], backend)
    const dialog = await screen.findByRole('dialog', { name: 'Edit task' })
    await within(dialog).findByRole('group', { name: 'Reminders' })
    const name = within(dialog).getByRole('textbox', { name: 'Name' })
    await user.clear(name)
    await user.type(name, 'Big shop')
    await addTime(user, dialog, '20:00')
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(
      await within(dialog).findByText("Big shop is saved, but its reminders aren't. Tap Retry."),
    ).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    expect(backend.renameTask).toHaveBeenCalledTimes(1)
    expect(backend.setReminders).toHaveBeenCalledTimes(2)
  })

  it('task: set_reminders refuses an ended task or a left group without a Retry', async () => {
    for (const [code, line] of [
      ['commitment_ended', "This task's deadline has passed. It can't change now."],
      ['not_member', "That's not on your plan anymore."],
    ] as const) {
      const user = userEvent.setup()
      const backend = createFakeBackend(undefined, { tasks: [TASK] })
      vi.mocked(backend.setReminders).mockRejectedValueOnce(new BackendError(code))
      const { unmount } = renderRoutes([`/me/plan/task-1?g=${TEST_GROUP.id}&kind=task`], backend)
      const dialog = await screen.findByRole('dialog', { name: 'Edit task' })
      await within(dialog).findByRole('group', { name: 'Reminders' })
      await addTime(user, dialog, '20:00')
      await user.click(within(dialog).getByRole('button', { name: 'Save' }))
      expect(await within(dialog).findByText(line)).toBeInTheDocument()
      expect(within(dialog).queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
      unmount()
    }
  })

  it('habit: set_reminders after leaving the group reads as wrapped up', async () => {
    const user = userEvent.setup()
    const backend = createFakeBackend(undefined, { commitments: [TEST_COMMITMENT] })
    vi.mocked(backend.setReminders).mockRejectedValueOnce(new BackendError('not_member'))
    renderRoutes([`/me/plan/c-gym?g=${TEST_GROUP.id}`], backend)
    const dialog = await screen.findByRole('dialog', { name: 'Edit habit' })
    await within(dialog).findByRole('group', { name: 'Reminders' })
    await addTime(user, dialog, '06:15')
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(await within(dialog).findByText("That's already wrapped up.")).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
  })

  it('reminders fail to load: the rest of the sheet works; Retry brings the field', async () => {
    const user = userEvent.setup()
    const backend = createFakeBackend(undefined, {
      commitments: [TEST_COMMITMENT],
      reminders: [GYM_REMINDER],
    })
    vi.mocked(backend.listMyReminders)
      .mockRejectedValueOnce(new BackendError('unknown'))
      .mockRejectedValueOnce(new BackendError('unknown'))
    renderRoutes([`/me/plan/c-gym?g=${TEST_GROUP.id}`], backend)
    const dialog = await screen.findByRole('dialog', { name: 'Edit habit' })
    expect(await within(dialog).findByText(LOAD_FAILED, {}, { timeout: 3000 })).toBeInTheDocument()
    // The schedule can still change.
    expect(within(dialog).getByRole('button', { name: 'More' })).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Reload' }))
    const reminders = await within(dialog).findByRole('group', { name: 'Reminders' })
    expect(within(reminders).getByLabelText('Reminder 1')).toHaveValue('07:00')
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    // Nothing changed: nothing sent.
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    expect(backend.setReminders).not.toHaveBeenCalled()
  })

  it('task: reminders fail to load: the line, then the field after Retry', async () => {
    const user = userEvent.setup()
    const backend = createFakeBackend(undefined, { tasks: [TASK] })
    vi.mocked(backend.listMyReminders)
      .mockRejectedValueOnce(new BackendError('unknown'))
      .mockRejectedValueOnce(new BackendError('unknown'))
    renderRoutes([`/me/plan/task-1?g=${TEST_GROUP.id}&kind=task`], backend)
    const dialog = await screen.findByRole('dialog', { name: 'Edit task' })
    expect(await within(dialog).findByText(LOAD_FAILED, {}, { timeout: 3000 })).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Reload' }))
    expect(await within(dialog).findByRole('group', { name: 'Reminders' })).toBeInTheDocument()
  })
})

describe('My reminders and My plan', () => {
  const STUDY: MyReminder = {
    ...GYM_REMINDER,
    reminderId: 'r-3',
    groupId: 'group-2',
    groupName: 'Book Club',
    commitmentId: 'c-study',
    presetKey: 'study',
    title: 'Study',
    localTime: '21:00',
  }

  it('Settings > My reminders lists them by group; a row opens the edit sheet on Reminders', async () => {
    const user = userEvent.setup()
    const backend = createFakeBackend(undefined, {
      commitments: [TEST_COMMITMENT],
      reminders: [GYM_REMINDER, { ...GYM_REMINDER, reminderId: 'r-2', localTime: '18:30' }, STUDY],
    })
    const { router } = renderRoutes([`/me/settings?g=${TEST_GROUP.id}`], backend)
    await user.click(await screen.findByRole('link', { name: 'My reminders' }))
    expect(
      await screen.findByRole('heading', { level: 1, name: 'My reminders' }),
    ).toBeInTheDocument()
    const gymRats = screen.getByRole('region', { name: 'Gym Rats' })
    expect(within(gymRats).getByRole('link', { name: 'Gym · 07:00, 18:30' })).toBeInTheDocument()
    const bookClub = screen.getByRole('region', { name: 'Book Club' })
    expect(within(bookClub).getByRole('link', { name: 'Study · 21:00' })).toHaveAttribute(
      'href',
      '/me/plan/c-study?g=group-2&focus=reminders',
    )

    await user.click(within(gymRats).getByRole('link', { name: 'Gym · 07:00, 18:30' }))
    const dialog = await screen.findByRole('dialog', { name: 'Edit habit' })
    const reminders = await within(dialog).findByRole('group', { name: 'Reminders' })
    await waitFor(() => expect(within(reminders).getByLabelText('Reminder 1')).toHaveFocus())
    await waitForGroupInUrl(router, TEST_GROUP.id)
  })

  it('with none: the empty line', async () => {
    renderRoutes([`/me/reminders?g=${TEST_GROUP.id}`], createFakeBackend())
    expect(
      await screen.findByText('No reminders yet. Add one from a habit or task.'),
    ).toBeInTheDocument()
  })

  it('My plan rows show their reminder times in meta', async () => {
    const gym: MyPlanItem = {
      commitmentId: 'c-gym',
      kind: 'commitment',
      section: 'current',
      state: 'active',
      presetKey: 'gym',
      customName: null,
      activityName: 'Gym',
      name: null,
      scheduleType: 'times_per_week',
      days: null,
      target: 3,
      endDate: null,
      deadline: null,
      startsOn: null,
      endsOn: null,
      canEdit: true,
      canDelete: false,
    }
    const backend = createFakeBackend(undefined, {
      myPlan: { [TEST_GROUP.id]: [gym, { ...gym, commitmentId: 'c-run', activityName: 'Run' }] },
      reminders: [GYM_REMINDER, { ...GYM_REMINDER, reminderId: 'r-2', localTime: '18:30' }],
    })
    renderRoutes([`/me/plan?g=${TEST_GROUP.id}`], backend)
    await screen.findByRole('heading', { level: 3, name: 'Run' })
    const gymRow = document.querySelector('[data-component="plan-row"][data-commitment-id="c-gym"]')
    const runRow = document.querySelector('[data-component="plan-row"][data-commitment-id="c-run"]')
    await waitFor(() =>
      expect(gymRow?.querySelector('[data-reminder-times]')).toHaveTextContent(
        'Reminders 07:00, 18:30',
      ),
    )
    expect(runRow?.querySelector('[data-reminder-times]')).toBeNull()
  })
})

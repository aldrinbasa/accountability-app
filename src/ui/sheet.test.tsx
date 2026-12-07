import { useState } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Sheet } from '@/ui/sheet'
import { runAfterSheetClose } from '@/ui/sheet-history'

/**
 * jsdom delivers the popstate of `history.back()` on a timer, which a loaded CI runner can delay past
 * the module's 500 ms fallback. This stand-in pops the sheet's entry on the next microtask (state
 * restored and popstate together, after back() returns), so the tests check sheet-history's own logic, not jsdom timing.
 */
function popBackPromptly() {
  const stack: unknown[] = []
  const push = window.history.pushState.bind(window.history)
  vi.spyOn(window.history, 'pushState').mockImplementation((state, unused, url) => {
    stack.push(window.history.state)
    push(state, unused, url)
  })
  vi.spyOn(window.history, 'back').mockImplementation(() => {
    // Like a browser: back() returns first; the state changes together with the popstate.
    const previous = stack.pop() ?? null
    queueMicrotask(() => {
      window.history.replaceState(previous, '')
      window.dispatchEvent(new PopStateEvent('popstate', { state: previous }))
    })
  })
}

afterEach(() => {
  vi.restoreAllMocks()
})

function dragHandle(): Element {
  const handle = document.querySelector('[data-sheet-drag]')
  if (!handle) throw new Error('no drag handle')
  return handle
}

function Harness({ dirty = false }: { dirty?: boolean }) {
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState('')
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        open
      </button>
      <Sheet open={open} onOpenChange={setOpen} title="Test sheet" dirty={dirty && value !== ''}>
        <input aria-label="note" value={value} onChange={(e) => setValue(e.target.value)} />
      </Sheet>
    </>
  )
}

/** Closes itself and asks for a callback once its history entry is gone (a pick inside a sheet). */
function PickHarness({ onPicked }: { onPicked: (sheetEntryOnTop: boolean) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        open
      </button>
      <Sheet open={open} onOpenChange={setOpen} title="Pick sheet">
        <button
          type="button"
          onClick={() => {
            setOpen(false)
            runAfterSheetClose(() => onPicked(window.history.state?.sheet === true))
          }}
        >
          pick
        </button>
      </Sheet>
    </>
  )
}

function TwoSheets() {
  const [which, setWhich] = useState<'a' | 'b' | null>(null)
  return (
    <>
      <button type="button" onClick={() => setWhich('a')}>
        open a
      </button>
      <Sheet open={which === 'a'} onOpenChange={(o) => !o && setWhich(null)} title="Sheet A">
        <button type="button" onClick={() => setWhich('b')}>
          open b
        </button>
      </Sheet>
      <Sheet open={which === 'b'} onOpenChange={(o) => !o && setWhich(null)} title="Sheet B">
        <p>b</p>
      </Sheet>
    </>
  )
}

describe('Sheet', () => {
  it('opens as a dialog with its title, focuses the first content control, returns focus on close', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const trigger = screen.getByRole('button', { name: 'open' })
    await user.click(trigger)

    expect(await screen.findByRole('dialog', { name: 'Test sheet' })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'note' })).toHaveFocus()

    await user.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await waitFor(() => expect(trigger).toHaveFocus())
  })

  it('with initialFocus="title", focuses the heading instead of the first control', async () => {
    render(
      <Sheet open onOpenChange={() => {}} title="Asked by itself" initialFocus="title">
        <button type="button">first</button>
      </Sheet>,
    )
    const heading = await screen.findByRole('heading', { name: 'Asked by itself' })
    await waitFor(() => expect(heading).toHaveFocus())
    expect(heading).toHaveAttribute('tabindex', '-1')
  })

  it('closes on Esc', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'open' }))
    await screen.findByRole('dialog')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('closes on system back (popstate)', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'open' }))
    await screen.findByRole('dialog')
    expect(window.history.state).toMatchObject({ sheet: true })

    act(() => window.history.back())
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(window.history.state?.sheet).not.toBe(true)
  })

  it('asks "Discard this?" before closing a sheet with unsaved input', async () => {
    const user = userEvent.setup()
    render(<Harness dirty />)
    await user.click(screen.getByRole('button', { name: 'open' }))
    await user.type(await screen.findByRole('textbox', { name: 'note' }), 'taco')

    await user.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.getByText('Discard this?')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Keep' }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'note' })).toHaveValue('taco')

    await user.keyboard('{Escape}')
    await user.click(screen.getByRole('button', { name: 'Discard' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('keeps only one sheet open at a time', async () => {
    const user = userEvent.setup()
    render(<TwoSheets />)
    await user.click(screen.getByRole('button', { name: 'open a' }))
    await user.click(await screen.findByRole('button', { name: 'open b' }))

    expect(await screen.findByRole('dialog', { name: 'Sheet B' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Sheet A' })).not.toBeInTheDocument()
  })

  it('drops its history entry after closing', async () => {
    popBackPromptly()
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'open' }))
    await screen.findByRole('dialog')
    expect(window.history.state?.sheet).toBe(true)

    await user.click(screen.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(window.history.state?.sheet).not.toBe(true))
  })

  it("runAfterSheetClose waits until the closed sheet's history entry is gone", async () => {
    popBackPromptly()
    const user = userEvent.setup()
    const onPicked = vi.fn()
    render(<PickHarness onPicked={onPicked} />)
    await user.click(screen.getByRole('button', { name: 'open' }))
    await user.click(await screen.findByRole('button', { name: 'pick' }))
    await waitFor(() => expect(onPicked).toHaveBeenCalledWith(false))
    expect(onPicked).toHaveBeenCalledTimes(1)
  })

  it('runAfterSheetClose runs right away with no sheet open', () => {
    const callback = vi.fn()
    runAfterSheetClose(callback)
    expect(callback).toHaveBeenCalledTimes(1)
  })

  it('on system back with unsaved input, asks first and keeps the sheet and its entry', async () => {
    const user = userEvent.setup()
    render(<Harness dirty />)
    await user.click(screen.getByRole('button', { name: 'open' }))
    await user.type(await screen.findByRole('textbox', { name: 'note' }), 'taco')

    act(() => window.history.back())
    expect(await screen.findByText('Discard this?')).toBeInTheDocument()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(window.history.state?.sheet).toBe(true)
  })

  it('while "Discard this?" shows, Esc, Close and back act as Keep', async () => {
    const user = userEvent.setup()
    render(<Harness dirty />)
    await user.click(screen.getByRole('button', { name: 'open' }))
    await user.type(await screen.findByRole('textbox', { name: 'note' }), 'taco')

    await user.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.getByText('Discard this?')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByText('Discard this?')).not.toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'note' })).toHaveValue('taco')

    await user.click(screen.getByRole('button', { name: 'Close' }))
    await user.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByText('Discard this?')).not.toBeInTheDocument()
    expect(screen.getByRole('dialog')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Close' }))
    act(() => window.history.back())
    await waitFor(() => expect(screen.queryByText('Discard this?')).not.toBeInTheDocument())
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(window.history.state?.sheet).toBe(true)
  })

  it('closes on a downward drag of 80px or more', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'open' }))
    await screen.findByRole('dialog')

    fireEvent.pointerDown(dragHandle(), { clientY: 100, pointerId: 1 })
    fireEvent.pointerMove(dragHandle(), { clientY: 190, pointerId: 1 })
    fireEvent.pointerUp(dragHandle(), { clientY: 190, pointerId: 1 })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('does not close when the drag is cancelled', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'open' }))
    await screen.findByRole('dialog')

    fireEvent.pointerDown(dragHandle(), { clientY: 100, pointerId: 1 })
    fireEvent.pointerMove(dragHandle(), { clientY: 200, pointerId: 1 })
    fireEvent.pointerCancel(dragHandle(), { clientY: 200, pointerId: 1 })
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })
})

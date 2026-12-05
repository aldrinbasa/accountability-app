import { fireEvent, render, screen } from '@testing-library/react'
import { TimeField } from '@/ui/time-field'

function setup(value: string | null) {
  const onChange = vi.fn()
  render(<TimeField label="Reminder 1" value={value} emptyText="Pick a time" onChange={onChange} />)
  return { onChange, input: screen.getByLabelText('Reminder 1') as HTMLInputElement }
}

describe('TimeField blur sync (Epic 6 retro F8)', () => {
  it('reports a native value that arrived without a change event when it loses focus', () => {
    const { onChange, input } = setup(null)
    input.focus()
    // iOS can commit a picked time without firing change: the DOM holds it, state does not.
    input.value = '07:30'
    fireEvent.blur(input)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith('07:30')
  })

  it('reports nothing on blur when the native value already matches', () => {
    const { onChange, input } = setup('07:30')
    input.focus()
    fireEvent.blur(input)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('a seconds-only format difference is no change; a new time reports HH:MM', () => {
    const { onChange, input } = setup('07:30')
    input.focus()
    input.value = '07:30:00'
    fireEvent.blur(input)
    expect(onChange).not.toHaveBeenCalled()
    input.value = '08:15:00'
    fireEvent.blur(input)
    expect(onChange).toHaveBeenCalledWith('08:15')
  })

  it('a change event still reports at once', () => {
    const { onChange, input } = setup(null)
    fireEvent.change(input, { target: { value: '18:00' } })
    expect(onChange).toHaveBeenCalledWith('18:00')
  })
})

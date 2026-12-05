import { forwardRef, useId, type ReactNode } from 'react'
import { Alarm } from '@phosphor-icons/react'
import { Icon } from '@/ui/icon'
import { cn } from '@/ui/lib/utils'

export interface TimeFieldProps {
  /** Accessible name of the native time input (the field has no visible label of its own). */
  label: string
  /** `HH:MM`, or null when empty. */
  value: string | null
  /** What the box reads when empty (e.g. "Pick a time"). */
  emptyText: string
  onChange: (value: string | null) => void
  /** Beside the box, e.g. a 44px remove button. */
  trailing?: ReactNode
  /** Note ids that describe the field (`aria-describedby`). */
  describedBy?: string
  id?: string
}

function openPicker(input: HTMLInputElement) {
  try {
    input.showPicker?.()
  } catch {
    // Not allowed here (e.g. no user gesture): the native input still opens on its own tap.
  }
}

/**
 * Time field (DESIGN.md `time-field`): a field-styled box with the alarm icon reading the chosen
 * time (`HH:MM`) or `emptyText`, with a transparent native `<input type="time">` over it, so a tap
 * opens the platform picker (iOS, Android; `showPicker` on desktop). The ref goes to the native input.
 * On blur it reports the native value when it differs from `value`: iOS can hold a picked time
 * without a change event, and the next render would drop it (Epic 6 retro F8).
 */
export const TimeField = forwardRef<HTMLInputElement, TimeFieldProps>(function TimeField(
  { label, value, emptyText, onChange, trailing, describedBy, id },
  ref,
) {
  const autoId = useId()
  const inputId = id ?? `time-${autoId}`
  return (
    <div className="flex items-center gap-2">
      <div
        className="relative flex min-h-target-min min-w-0 flex-1 items-center gap-2 rounded-wob-sm border-[2.5px] border-line bg-card px-3 py-2 text-ink type-body"
        data-time-box=""
      >
        <Icon icon={Alarm} size={20} />
        <span
          aria-hidden="true"
          className={cn('min-w-0 flex-1 tabular-nums', value === null && 'text-muted')}
        >
          {value ?? emptyText}
        </span>
        <input
          ref={ref}
          id={inputId}
          type="time"
          step={60}
          value={value ?? ''}
          aria-label={label}
          aria-describedby={describedBy}
          onClick={(event) => openPicker(event.currentTarget)}
          onChange={(event) => onChange(event.target.value === '' ? null : event.target.value)}
          onBlur={(event) => {
            // HH:MM only: a native "HH:MM:SS" for the same minute is no change.
            const raw = event.target.value.slice(0, 5)
            const native = raw === '' ? null : raw
            if (native !== value) onChange(native)
          }}
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
        />
      </div>
      {trailing}
    </div>
  )
})

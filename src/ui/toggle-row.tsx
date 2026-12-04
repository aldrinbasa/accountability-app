import { Check, type Icon as PhosphorIcon } from '@phosphor-icons/react'
import { Icon } from '@/ui/icon'
import { cn } from '@/ui/lib/utils'

export interface ToggleRowProps {
  icon: PhosphorIcon
  label: string
  checked: boolean
  /** Called with the new value on a tap anywhere on the row. */
  onChange: (next: boolean) => void
}

/**
 * List row with a toggle (UX-DR81): a 52px row whose whole surface is one `role="switch"` button
 * (`aria-checked`), the icon left, the label, and a 50x30 track right: `success` with a check in the
 * knob when on, a lined empty track when off. Applies at once; the caller saves and reverts.
 */
export function ToggleRow({ icon, label, checked, onChange }: ToggleRowProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      data-component="toggle-row"
      className="flex min-h-row-min w-full items-center gap-3 rounded-wob px-3 py-2 text-left text-ink press-overlay"
    >
      <Icon icon={icon} size={24} />
      <span className="flex-1 type-body">{label}</span>
      <span
        aria-hidden="true"
        className={cn(
          'relative inline-flex h-[30px] w-[50px] flex-none items-center rounded-full border-[2.5px] border-line transition-colors duration-[180ms]',
          checked ? 'bg-success' : 'bg-paper',
        )}
      >
        <span
          data-knob=""
          className={cn(
            'absolute left-[2px] flex size-[21px] items-center justify-center rounded-full border-2 border-line bg-card text-success transition-transform duration-[220ms] ease-[cubic-bezier(.3,1.4,.5,1)]',
            checked && 'translate-x-[19px]',
          )}
        >
          {checked ? <Check weight="bold" size={13} /> : null}
        </span>
      </span>
    </button>
  )
}

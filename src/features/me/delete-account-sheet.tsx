import { useRef, useState } from 'react'
import { DELETE_ACCOUNT_COPY, deleteGateOpen, outboxLossLine } from '@/domain/account'
import { backendErrorCode } from '@/domain/error-codes'
import { useDeleteAccount } from '@/data/account'
import { isOffline } from '@/data/connectivity'
import { Button } from '@/ui/button'
import { InlineRetry } from '@/ui/inline-retry'
import { Sheet } from '@/ui/sheet'
import { TextField } from '@/ui/text-field'
import { showToast } from '@/ui/toast'

export interface DeleteAccountSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Photos still waiting in this account's outbox (lost with the account). */
  waiting: number
}

type Failure = 'offline' | 'failed'

/**
 * "Delete your account?" confirm Sheet (Story 7.2, UX-DR58): the story line, the outbox-loss line
 * when photos are waiting, a labeled field that must read DELETE (case-sensitive, trimmed) and one
 * coral "Delete account" button. The button stays fully drawn (no disabled look anywhere) but is
 * `aria-disabled` until the field matches; a tap before that moves focus to the field. Offline or a
 * failed call shows Inline retry, keeps the typed text and clears nothing. On success the account's
 * local state is cleared, every session ends, and the gate opens /signin with "Account deleted.".
 */
export function DeleteAccountSheet({ open, onOpenChange, waiting }: DeleteAccountSheetProps) {
  const deleteAccount = useDeleteAccount()
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [hinted, setHinted] = useState(false)
  const busyRef = useRef(false)
  const fieldRef = useRef<HTMLInputElement>(null)
  const ready = deleteGateOpen(typed)
  const lossLine = outboxLossLine(waiting)

  async function confirm() {
    if (busyRef.current) return
    if (!ready) {
      setHinted(true)
      fieldRef.current?.focus()
      return
    }
    if (isOffline()) {
      setFailure('offline')
      return
    }
    busyRef.current = true
    setBusy(true)
    setFailure(null)
    try {
      await deleteAccount()
    } catch (error) {
      busyRef.current = false
      setBusy(false)
      setFailure(backendErrorCode(error) === 'network' ? 'offline' : 'failed')
      return
    }
    showToast(DELETE_ACCOUNT_COPY.done)
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next && busyRef.current) return
        if (!next) {
          setTyped('')
          setFailure(null)
          setHinted(false)
        }
        onOpenChange(next)
      }}
      title={DELETE_ACCOUNT_COPY.title}
    >
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          void confirm()
        }}
      >
        <p className="type-body">{DELETE_ACCOUNT_COPY.body}</p>
        {lossLine ? <p className="type-body-strong text-miss">{lossLine}</p> : null}
        <TextField
          ref={fieldRef}
          label={DELETE_ACCOUNT_COPY.fieldLabel}
          value={typed}
          onChange={(event) => {
            setTyped(event.target.value)
            setHinted(false)
          }}
          autoComplete="off"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="done"
          error={hinted && !ready ? DELETE_ACCOUNT_COPY.fieldError : undefined}
          data-autofocus
        />
        {failure ? (
          <InlineRetry onRetry={() => void confirm()} retryLabel={DELETE_ACCOUNT_COPY.retry}>
            {failure === 'offline' ? DELETE_ACCOUNT_COPY.offline : DELETE_ACCOUNT_COPY.failed}
          </InlineRetry>
        ) : null}
        <Button
          type="submit"
          variant="primary"
          fullWidth
          busy={busy}
          busyLabel={DELETE_ACCOUNT_COPY.deleting}
          aria-disabled={!ready || undefined}
        >
          {DELETE_ACCOUNT_COPY.confirm}
        </Button>
      </form>
    </Sheet>
  )
}

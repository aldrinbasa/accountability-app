import { PUSH_COPY } from '@/domain/push'
import { usePushHelpPlatform } from '@/data/push'
import { Button } from '@/ui/button'
import { Sheet } from '@/ui/sheet'

/**
 * Push is `denied` (Story 6.1): the OS will not prompt again, so "Turn on" opens these steps for
 * allowing notifications in this device's settings (iPhone or iPad app, Android app, Android
 * browser, computer).
 */
export function PushBlockedSheet({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const platform = usePushHelpPlatform()
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={PUSH_COPY.blockedTitle}
      description={PUSH_COPY.blockedIntro}
    >
      <div className="flex flex-col gap-4">
        <ol className="flex list-decimal flex-col gap-2 pl-6 type-body">
          {PUSH_COPY.blockedSteps[platform].map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        <Button variant="primary" fullWidth onClick={() => onOpenChange(false)}>
          {PUSH_COPY.done}
        </Button>
      </div>
    </Sheet>
  )
}

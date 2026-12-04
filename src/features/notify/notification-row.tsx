import {
  Alarm,
  Clock,
  Ranking,
  Scales,
  SealCheck,
  Sparkle,
  Trophy,
  type Icon as PhosphorIcon,
} from '@phosphor-icons/react'
import { formatFeedStamp } from '@/domain/feed'
import { NOTIFICATIONS_COPY, type AppNotification } from '@/domain/notifications'
import { notificationText } from '@/domain/notification-copy'
import { Icon } from '@/ui/icon'
import { cn } from '@/ui/lib/utils'

/** The event icon per type (no actor avatars yet). */
const TYPE_ICONS: Readonly<Record<string, PhosphorIcon>> = {
  nudge: Clock,
  reminder: Alarm,
  votes_to_cast: Scales,
  vote_results: SealCheck,
  overtaken: Ranking,
  weekly_winner: Trophy,
}

export interface NotificationRowProps {
  notification: AppNotification
  /** The member's time zone, for the time in the meta line. */
  zone: string
  now: Date
  onOpen: (notification: AppNotification) => void
}

/**
 * One Notification row (Story 6.2, UX-DR19): event icon, the text from the copy table, then the
 * group name and time in `meta` `muted`. Unread: `body-strong` and a 10px `success` dot, also read
 * out ("unread"). The whole row is one button; tapping it marks it read and opens its route.
 */
export function NotificationRow({ notification, zone, now, onOpen }: NotificationRowProps) {
  const { text, groupName } = notificationText(notification)
  const unread = notification.readAt === null
  const time = formatFeedStamp(notification.createdAt, zone, now)
  const meta = [groupName, time].filter((part) => part).join(' · ')
  return (
    <button
      type="button"
      onClick={() => onOpen(notification)}
      data-component="notification-row"
      data-unread={unread || undefined}
      className="flex min-h-row-min w-full items-start gap-3 px-3 py-3 text-left text-ink press-overlay"
    >
      <span className="mt-[2px] flex-none text-ink">
        <Icon icon={TYPE_ICONS[notification.type] ?? Sparkle} size={24} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className={cn(unread ? 'type-body-strong' : 'type-body')}>{text}</span>
        {meta ? <span className="type-meta text-muted">{meta}</span> : null}
      </span>
      {unread ? (
        <>
          <span
            aria-hidden="true"
            className="mt-[7px] size-[10px] flex-none rounded-full bg-success"
          />
          <span className="sr-only">{`, ${NOTIFICATIONS_COPY.unread}`}</span>
        </>
      ) : null}
    </button>
  )
}

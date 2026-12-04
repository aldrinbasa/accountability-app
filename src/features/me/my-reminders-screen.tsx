import { useId } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { Alarm, ArrowLeft, CaretRight, CloudSlash } from '@phosphor-icons/react'
import { CUSTOM_ACTIVITY_ICON, presetIcon } from '@/domain/activities'
import { GROUP_COPY } from '@/domain/groups'
import {
  groupReminders,
  REMINDER_COPY,
  reminderEditSearch,
  reminderRowText,
  type ReminderGroup,
} from '@/domain/reminders'
import { useMyReminders } from '@/data/reminders'
import { EmptyState } from '@/ui/empty-state'
import { Icon } from '@/ui/icon'
import { IconButton } from '@/ui/icon-button'
import { Skeleton, SkeletonBar, SkeletonBlock } from '@/ui/skeleton'
import { cameFromMe, pushedFromMeState } from '@/features/me/pushed-from-me'

/**
 * Me > Settings > My reminders (`/me/reminders`, Story 6.4, UX-DR104): a pushed screen with a 44px
 * back button, the h1 "My reminders", then every reminder from `get_my_reminders` grouped by group
 * (an h2 per group), one row per habit or task ("Gym · 07:00, 18:30"). A row opens that habit's or
 * task's edit sheet on its Reminders field (My plan's deep link, `?focus=reminders`). With none it
 * reads "No reminders yet. Add one from a habit or task."
 */
export function MyRemindersScreen() {
  const location = useLocation()
  const navigate = useNavigate()
  const query = useMyReminders()
  const reminders = query.data

  function back() {
    if (cameFromMe(location.state)) void navigate(-1)
    else void navigate({ pathname: '/me/settings', search: location.search }, { replace: true })
  }

  return (
    <div className="flex flex-col gap-stack pt-4">
      <div>
        <IconButton icon={ArrowLeft} label="Back" onClick={back} />
      </div>
      <h1 tabIndex={-1} className="type-headline">
        {REMINDER_COPY.myReminders}
      </h1>
      {reminders ? (
        reminders.length > 0 ? (
          groupReminders(reminders).map((group) => (
            <ReminderGroupSection key={group.groupId} group={group} />
          ))
        ) : (
          <EmptyState icon={Alarm} line={REMINDER_COPY.empty} />
        )
      ) : query.isError ? (
        <EmptyState
          icon={CloudSlash}
          line={GROUP_COPY.loadFailedLine}
          body={GROUP_COPY.loadFailedBody}
          action={{ label: GROUP_COPY.tryAgain, onClick: () => void query.refetch() }}
        />
      ) : (
        <Skeleton>
          <SkeletonBlock>
            <SkeletonBar />
            <SkeletonBar className="w-1/3" />
          </SkeletonBlock>
        </Skeleton>
      )}
    </div>
  )
}

function ReminderGroupSection({ group }: { group: ReminderGroup }) {
  const { state } = useLocation()
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h2 id={headingId} className="type-title">
        {group.groupName}
      </h2>
      <ul className="card flex flex-col p-0" data-component="reminder-list">
        {group.items.map((item) => (
          <li key={item.commitmentId}>
            <Link
              to={{
                pathname: `/me/plan/${item.commitmentId}`,
                search: reminderEditSearch(group.groupId, item.kind),
              }}
              state={pushedFromMeState(state)}
              className="flex min-h-row-min w-full items-center gap-3 rounded-wob px-3 text-ink type-body press-overlay"
              data-commitment-id={item.commitmentId}
            >
              <Icon
                icon={item.presetKey !== null ? presetIcon(item.presetKey) : CUSTOM_ACTIVITY_ICON}
                size={24}
              />
              <span className="min-w-0 flex-1 break-words">
                {reminderRowText(item.title, item.times)}
              </span>
              <Icon icon={CaretRight} size={20} />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}

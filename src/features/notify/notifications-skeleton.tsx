import { Skeleton, SkeletonBar, SkeletonBlock } from '@/ui/skeleton'

/** The Notifications list's cold-load skeleton (after 300 ms): 5 notification-row blocks. */
export function NotificationsSkeleton() {
  return (
    <Skeleton>
      <div className="flex flex-col gap-3" data-component="notifications-skeleton">
        {[0, 1, 2, 3, 4].map((index) => (
          <SkeletonBlock key={index}>
            <SkeletonBar />
          </SkeletonBlock>
        ))}
      </div>
    </Skeleton>
  )
}

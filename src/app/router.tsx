import { createBrowserRouter, type RouteObject } from 'react-router'
import {
  AuthGate,
  InstallLayout,
  JoinLayout,
  LegalLayout,
  SetupLayout,
  SignInLayout,
} from '@/app/auth-gate'
import { AppShell } from '@/app/shell/app-shell'
import { RedirectToToday } from '@/app/shell/redirect-to-today'
import { TodayScreen } from '@/app/screens/today'
import { FeedScreen } from '@/app/screens/feed'
import { BoardScreen } from '@/app/screens/board'
import { MeScreen } from '@/app/screens/me'
import { SettingsScreen } from '@/app/screens/settings'
import { WinnerScreen } from '@/app/screens/winner'
import { MemberProfileScreen } from '@/app/screens/member-profile'
import { NotificationsScreen } from '@/app/screens/notifications'
import { CodeScreen } from '@/features/auth/code-screen'
import { SignInScreen } from '@/features/auth/sign-in-screen'
import { JoinScreen } from '@/features/group/join-screen'
import { GroupSettingsScreen } from '@/features/me/group-settings-screen'
import { MyRemindersScreen } from '@/features/me/my-reminders-screen'
import { SetupScreen } from '@/features/me/setup-screen'
import { InstallScreen } from '@/features/install/install-screen'
import { MyPlanScreen } from '@/features/plan/my-plan-screen'
import { PrivacyPage } from '@/features/legal/privacy-page'
import { TermsPage } from '@/features/legal/terms-page'

export const routes: RouteObject[] = [
  // Pre-auth screens, outside the shell. Signed in, they forward to `next` or /today.
  {
    element: <SignInLayout />,
    children: [
      { path: 'signin', element: <SignInScreen /> },
      { path: 'signin/code', element: <CodeScreen /> },
    ],
  },
  // Privacy policy and terms (Story 7.7): static, signed in or out, outside the shell.
  {
    element: <LegalLayout />,
    children: [
      { path: 'privacy', element: <PrivacyPage /> },
      { path: 'terms', element: <TermsPage /> },
    ],
  },
  // Everything else needs a session, and (except /setup and /install) a profile.
  {
    element: <AuthGate />,
    children: [
      // Install guide: right after sign-in (before Setup), or from the Today Banner / Hint.
      {
        element: <InstallLayout />,
        children: [{ path: 'install', element: <InstallScreen /> }],
      },
      {
        element: <SetupLayout />,
        children: [{ path: 'setup', element: <SetupScreen /> }],
      },
      // Join by invite: full screen, no nav. A signed-out invitee comes back here after sign-in.
      {
        element: <JoinLayout />,
        children: [{ path: 'join/:code', element: <JoinScreen /> }],
      },
      {
        element: <AppShell />,
        children: [
          { index: true, element: <RedirectToToday /> },
          { path: 'today', element: <TodayScreen /> },
          { path: 'feed', element: <FeedScreen /> },
          // A check-in deep link: the Feed anchored on that polaroid (Story 3.4).
          { path: 'feed/c/:checkinId', element: <FeedScreen /> },
          // A Vote card deep link: the Feed anchored on that challenge (Story 5.2).
          { path: 'feed/v/:voteId', element: <FeedScreen /> },
          { path: 'board', element: <BoardScreen /> },
          // A member's profile in the group (Story 4.6), pushed from the Board.
          { path: 'board/m/:userId', element: <MemberProfileScreen /> },
          // The Winner card deep link (Story 4.5), over the Feed.
          { path: 'winner/:weekStart', element: <WinnerScreen /> },
          { path: 'me', element: <MeScreen /> },
          { path: 'me/settings', element: <SettingsScreen /> },
          // Me > Settings > My reminders (Story 6.4).
          { path: 'me/reminders', element: <MyRemindersScreen /> },
          { path: 'me/plan', element: <MyPlanScreen /> },
          { path: 'me/plan/:commitmentId', element: <MyPlanScreen /> },
          { path: 'me/groups/:groupId', element: <GroupSettingsScreen /> },
          // The bell's list (Story 6.2), a pushed screen over the tab it was opened from.
          { path: 'notifications', element: <NotificationsScreen /> },
        ],
      },
      { path: '*', element: <RedirectToToday /> },
    ],
  },
]

/** History routing only (never hash routes), so deep links like /join/{code} work. */
export function createAppRouter() {
  return createBrowserRouter(routes)
}

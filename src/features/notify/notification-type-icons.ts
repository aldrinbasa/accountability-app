import {
  Alarm,
  Clock,
  Ranking,
  Scales,
  SealCheck,
  Trophy,
  type Icon as PhosphorIcon,
} from '@phosphor-icons/react'

/**
 * The event icon per type (no actor avatars yet): the bell list's rows and the Settings toggles
 * (Story 6.8).
 */
export const TYPE_ICONS: Readonly<Record<string, PhosphorIcon>> = {
  nudge: Clock,
  reminder: Alarm,
  votes_to_cast: Scales,
  vote_results: SealCheck,
  overtaken: Ranking,
  weekly_winner: Trophy,
}

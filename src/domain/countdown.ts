/**
 * The one countdown formatter (Epic 6 retro D4): time left until `closesAt`, in whole hours rounded
 * down, or under an hour in minutes (at least 1). Null when `closesAt` is malformed or has passed.
 * The vote kicker, freeze-vote kicker, challenge chip ("N H LEFT" / "N MIN LEFT", spoken "N hours
 * left") and the freeze meta ("N h left") all read it.
 */
export interface TimeLeft {
  unit: 'hour' | 'minute'
  n: number
}

export function timeLeft(closesAt: string, now: Date): TimeLeft | null {
  const closes = Date.parse(closesAt)
  if (Number.isNaN(closes)) return null
  const left = closes - now.getTime()
  if (left <= 0) return null
  const hours = Math.floor(left / 3_600_000)
  if (hours >= 1) return { unit: 'hour', n: hours }
  return { unit: 'minute', n: Math.max(1, Math.floor(left / 60_000)) }
}

/** "21 H LEFT" / "5 MIN LEFT" (kickers and chips). */
export function timeLeftCaps(left: TimeLeft): string {
  return left.unit === 'hour' ? `${left.n} H LEFT` : `${left.n} MIN LEFT`
}

/** "21 h left" / "5 min left" (meta lines). */
export function timeLeftShort(left: TimeLeft): string {
  return left.unit === 'hour' ? `${left.n} h left` : `${left.n} min left`
}

/** "21 hours left" / "1 minute left" (the spoken form). */
export function timeLeftSpoken(left: TimeLeft): string {
  const word = left.unit === 'hour' ? 'hour' : 'minute'
  return `${left.n} ${left.n === 1 ? word : `${word}s`} left`
}

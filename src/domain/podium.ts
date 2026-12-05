/**
 * The one podium grouping (Epic 6 retro D4), shared by the Board and the Winner card: a locked
 * week's winners all stand on the 1st place (one crown, even when sessions stored them as rank 2 or
 * lower), then the other members holding ranks 1, 2 and 3 on their own places (rank 1 only when
 * there is no winner). Members sharing a rank share a place; each place keeps the input order.
 */
export interface PodiumPlace<T> {
  place: 1 | 2 | 3
  members: T[]
}

export function podiumPlaces<T extends { isWinner: boolean; rank: number | null }>(
  members: readonly T[],
): PodiumPlace<T>[] {
  const winners = members.filter((member) => member.isWinner)
  const places: PodiumPlace<T>[] = []
  if (winners.length > 0) places.push({ place: 1, members: winners })
  for (const place of [1, 2, 3] as const) {
    if (place === 1 && winners.length > 0) continue
    const holders = members.filter((member) => !member.isWinner && member.rank === place)
    if (holders.length > 0) places.push({ place, members: holders })
  }
  return places
}

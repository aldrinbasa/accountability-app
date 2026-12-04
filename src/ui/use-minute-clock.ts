import { useEffect, useState } from 'react'

/**
 * The clock screens compare the server's timestamps with: taken on mount, then once a minute
 * ("21 h left", whether a window is still open, Feed stamps). Never used for window math (AD-11).
 */
export function useMinuteClock(): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60_000)
    return () => clearInterval(id)
  }, [])
  return now
}

/**
 * The "now" a screen compares server times with: the later of the query's last fetch
 * (`dataUpdatedAt`) and the minute clock, so a saved list opened the next morning reads as then,
 * and a list left open moves on once a minute. A render never reads the clock itself.
 */
export function useQueryNow(dataUpdatedAt: number): Date {
  const clock = useMinuteClock()
  return new Date(Math.max(dataUpdatedAt, clock.getTime()))
}

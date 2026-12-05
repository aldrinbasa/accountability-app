/**
 * Calendar-date formatting shared by the domain (Epic 2 retro D3): the one `YYYY-MM-DD` parser and
 * the day and month name tables. Formatting only, never week math: the server owns weeks (AD-11).
 */

/** Short day names by JavaScript day number (`getDay` / `getUTCDay`): Sunday = 0. */
export const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

/** Long day names by JavaScript day number: Sunday = 0. */
export const DAY_LONG = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const

/** Short month names by JavaScript month number (`getMonth` / `getUTCMonth`): January = 0. */
export const MONTH_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const

/**
 * A server date (`YYYY-MM-DD`) as a calendar date at UTC midnight. Read with the `getUTC*` methods,
 * so the device zone never moves it to another day. Null when the text is not in that form.
 */
export function parseIsoDate(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return null
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
  return Number.isNaN(date.getTime()) ? null : date
}

/** A server date that names a real day ('2026-02-30' would roll to 2 Mar: null instead). */
function exactIsoDate(isoDate: string | null): Date | null {
  const date = isoDate === null ? null : parseIsoDate(isoDate)
  return date !== null && date.toISOString().slice(0, 10) === isoDate ? date : null
}

/**
 * "Sat": the short weekday of a server date (`YYYY-MM-DD`), read as that date (no zone shift).
 * Empty when the date is missing or malformed. The one day formatter (Epic 6 retro D4).
 */
export function shortDayOf(isoDate: string | null): string {
  const date = exactIsoDate(isoDate)
  return date === null ? '' : (DAY_SHORT[date.getUTCDay()] ?? '')
}

/** "13 Nov": the day and short month of a server date; empty when missing or malformed. */
export function dayMonthOf(isoDate: string | null): string {
  const date = exactIsoDate(isoDate)
  return date === null ? '' : `${date.getUTCDate()} ${MONTH_SHORT[date.getUTCMonth()] ?? ''}`
}

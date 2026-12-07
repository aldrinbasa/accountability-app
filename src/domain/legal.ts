/**
 * Story 7.7: the privacy policy and terms pages. The texts live in src/features/legal; the facts
 * they share (contact address, date) and the link copy live here.
 *
 * Both texts describe the app as built: when a retention period, a processor or the delete flow
 * changes, change the text and LEGAL_LAST_UPDATED together. The texts are a draft until the owner's
 * review recorded in docs/launch-checklist.md.
 */

/** A role address on the app's own domain; the owner makes it receive mail before launch. */
export const LEGAL_CONTACT_EMAIL = 'privacy@proofy.aldrinbasa.online'

/** ISO date of the last change to either text. */
export const LEGAL_LAST_UPDATED = '2026-12-08'

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const

/** "8 December 2026" from an ISO date (no time zone involved: the date is a calendar day). */
export function formatLegalDate(iso: string): string {
  const [year, month, day] = iso.split('-').map(Number)
  return `${day} ${MONTHS[(month ?? 1) - 1]} ${year}`
}

export const PRIVACY_PATH = '/privacy'
export const TERMS_PATH = '/terms'

export const LEGAL_COPY = {
  privacyTitle: 'Privacy policy',
  termsTitle: 'Terms',
  lastUpdated: (iso: string) => `Last updated ${formatLegalDate(iso)}`,
  back: 'Back',
  /** Sign-in: "By continuing you agree to the Terms and Privacy policy." with both linked. */
  consentBefore: 'By continuing you agree to the ',
  consentTerms: 'Terms',
  consentAnd: ' and ',
  consentPrivacy: 'Privacy policy',
  consentAfter: '.',
  settingsPrivacy: 'Privacy policy',
  settingsTerms: 'Terms',
} as const

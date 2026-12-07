/**
 * The 8-week survey (Story 7.5, PRD SM-3): one question, shown once on Me when the server says it
 * is due (56 days after the member first joined any group). Any dismissal is stored as `dismissed`.
 */

export const SURVEY_ANSWERS = ['more', 'same', 'less', 'dismissed'] as const

export type SurveyAnswer = (typeof SURVEY_ANSWERS)[number]

/** The three answers a member can pick, in the order the Sheet shows them. */
export type SurveyChoice = Exclude<SurveyAnswer, 'dismissed'>

export interface SurveyStatus {
  due: boolean
}

export const SURVEY_COPY = {
  title: 'Quick question',
  question: 'Since joining Proofy, do you do your thing more often than before?',
  options: [
    { answer: 'more', label: 'More often' },
    { answer: 'same', label: 'About the same' },
    { answer: 'less', label: 'Less often' },
  ] as const satisfies ReadonlyArray<{ answer: SurveyChoice; label: string }>,
  thanks: 'Thanks. Noted.',
} as const

export function isSurveyAnswer(value: unknown): value is SurveyAnswer {
  return typeof value === 'string' && (SURVEY_ANSWERS as readonly string[]).includes(value)
}

import { describe, expect, it } from 'vitest'
import { isSurveyAnswer, SURVEY_COPY } from '@/domain/survey'

describe('survey copy (Story 7.5)', () => {
  it('uses the exact AC strings', () => {
    expect(SURVEY_COPY.title).toBe('Quick question')
    expect(SURVEY_COPY.question).toBe(
      'Since joining Proofy, do you do your thing more often than before?',
    )
    expect(SURVEY_COPY.options.map((option) => option.label)).toEqual([
      'More often',
      'About the same',
      'Less often',
    ])
    expect(SURVEY_COPY.options.map((option) => option.answer)).toEqual(['more', 'same', 'less'])
    expect(SURVEY_COPY.thanks).toBe('Thanks. Noted.')
  })

  it('knows the stored answers', () => {
    expect(isSurveyAnswer('dismissed')).toBe(true)
    expect(isSurveyAnswer('more')).toBe(true)
    expect(isSurveyAnswer('maybe')).toBe(false)
    expect(isSurveyAnswer(null)).toBe(false)
  })
})

import { isSurveyAnswer } from '@/domain/survey'
import { BackendError } from '@/domain/error-codes'
import type { BackendPort } from '@/ports/backend-port'
import { supabase } from '@/adapters/supabase/client'
import { toBackendError } from '@/adapters/supabase/rpc-error'

/**
 * The 8-week survey (Story 7.5): `survey_status` (one row, `due`) and `answer_survey` (stores once,
 * returns the stored row). Clients never write `survey_responses` directly. Spread into
 * `supabaseBackendAdapter`.
 */
export const surveyAdapter: Pick<BackendPort, 'getSurveyStatus' | 'answerSurvey'> = {
  async getSurveyStatus() {
    const { data, error, status } = await supabase.rpc('survey_status')
    if (error) throw toBackendError(error, status)
    const row = Array.isArray(data) ? data[0] : data
    return { due: row?.due === true }
  },

  async answerSurvey(answer) {
    const { data, error, status } = await supabase.rpc('answer_survey', { p_answer: answer })
    if (error) throw toBackendError(error, status)
    const stored: unknown = (data as { answer?: unknown } | null)?.answer
    if (!isSurveyAnswer(stored))
      throw new BackendError('unknown', 'answer_survey returned no answer')
    return stored
  },
}

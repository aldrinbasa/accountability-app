import { useMemo } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { SurveyAnswer, SurveyStatus } from '@/domain/survey'
import type { BackendPort } from '@/ports/backend-port'
import { useBackendContext } from '@/data/backend-context-value'

/** `['survey', 'me']`: whether the signed-in member's 8-week survey is due (Story 7.5). */
export function surveyStatusKey() {
  return ['survey', 'me'] as const
}

export interface SurveyRepository {
  status(): Promise<SurveyStatus>
  answer(answer: SurveyAnswer): Promise<SurveyAnswer>
}

/** Survey reads and the one write over `BackendPort` (AD-2). */
export function createSurveyRepository(backend: BackendPort): SurveyRepository {
  return {
    status: () => backend.getSurveyStatus(),
    answer: (answer) => backend.answerSurvey(answer),
  }
}

function useSurveyRepository(hook: string): SurveyRepository {
  const { backend } = useBackendContext(hook)
  return useMemo(() => createSurveyRepository(backend), [backend])
}

/**
 * `survey_status` (Story 7.5), asked fresh on every Me visit while `enabled` (online). Never
 * persisted (an offline restore must not show the Sheet), never retried, and a failure stays silent
 * (no "Couldn't refresh." toast): the survey simply waits for the next visit.
 */
export function useSurveyStatus(enabled: boolean) {
  const repository = useSurveyRepository('useSurveyStatus')
  return useQuery({
    queryKey: surveyStatusKey(),
    queryFn: () => repository.status(),
    enabled,
    staleTime: 0,
    retry: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    meta: { persist: false, silentRefresh: true },
  })
}

/**
 * `answer_survey` (Story 7.5). The cached status reads "not due" from the start, so the Sheet never
 * reopens on this device whatever the answer's fate; a failed save leaves the server due, and the
 * next online Me visit asks again.
 */
export function useAnswerSurvey() {
  const repository = useSurveyRepository('useAnswerSurvey')
  const queryClient = useQueryClient()
  return useMutation({
    mutationKey: ['survey', 'answer'],
    networkMode: 'always',
    mutationFn: (answer: SurveyAnswer) => repository.answer(answer),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: surveyStatusKey() })
      queryClient.setQueryData<SurveyStatus>(surveyStatusKey(), { due: false })
    },
  })
}

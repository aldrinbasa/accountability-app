import type { BackendErrorCode } from '@/domain/error-codes'
import { supabaseBackendAdapter as adapter } from '@/adapters/supabase/backend-adapter'

const rpc = vi.hoisted(() => vi.fn())

vi.mock('@/adapters/supabase/client', () => ({
  supabase: { rpc },
  supabaseUrl: 'https://proj.supabase.co',
}))

function pgError(message: string) {
  return { message, details: '', hint: '', code: 'P0001', name: 'PostgrestError' }
}

async function codeOf(promise: Promise<unknown>): Promise<BackendErrorCode> {
  try {
    await promise
  } catch (error) {
    return (error as { code: BackendErrorCode }).code
  }
  throw new Error('expected a rejection')
}

describe('survey RPCs (Story 7.5)', () => {
  beforeEach(() => rpc.mockReset())

  it('reads due from the one survey_status row', async () => {
    rpc.mockResolvedValueOnce({ data: [{ due: true }], error: null, status: 200 })
    expect(await adapter.getSurveyStatus()).toEqual({ due: true })
    expect(rpc).toHaveBeenLastCalledWith('survey_status')
    rpc.mockResolvedValueOnce({ data: [{ due: false }], error: null, status: 200 })
    expect(await adapter.getSurveyStatus()).toEqual({ due: false })
    rpc.mockResolvedValueOnce({ data: [], error: null, status: 200 })
    expect(await adapter.getSurveyStatus()).toEqual({ due: false })
  })

  it('sends the answer and returns the stored one', async () => {
    rpc.mockResolvedValueOnce({
      data: { user_id: 'user-1', answer: 'more', answered_at: '2026-12-07T10:00:00+00:00' },
      error: null,
      status: 200,
    })
    expect(await adapter.answerSurvey('less')).toBe('more')
    expect(rpc).toHaveBeenLastCalledWith('answer_survey', { p_answer: 'less' })
  })

  it('maps invalid_answer, no response as network and a malformed row as unknown', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: pgError('invalid_answer'), status: 400 })
    expect(await codeOf(adapter.answerSurvey('more'))).toBe('invalid_answer')
    rpc.mockResolvedValueOnce({ data: null, error: pgError('Failed to fetch'), status: 0 })
    expect(await codeOf(adapter.getSurveyStatus())).toBe('network')
    rpc.mockResolvedValueOnce({ data: null, error: null, status: 200 })
    expect(await codeOf(adapter.answerSurvey('more'))).toBe('unknown')
  })
})

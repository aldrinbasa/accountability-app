import {
  DELETED_MEMBER_NAME,
  deleteGateOpen,
  deletedMemberId,
  isDeletedMemberId,
  outboxLossLine,
} from '@/domain/account'

describe('deleteGateOpen', () => {
  it('opens only for DELETE exactly, trimmed', () => {
    expect(deleteGateOpen('DELETE')).toBe(true)
    expect(deleteGateOpen('  DELETE ')).toBe(true)
    expect(deleteGateOpen('delete')).toBe(false)
    expect(deleteGateOpen('Delete')).toBe(false)
    expect(deleteGateOpen('DELETE!')).toBe(false)
    expect(deleteGateOpen('DEL ETE')).toBe(false)
    expect(deleteGateOpen('')).toBe(false)
  })
})

describe('outboxLossLine', () => {
  it('names the waiting photos, singular and plural, and nothing with none', () => {
    expect(outboxLossLine(0)).toBeNull()
    expect(outboxLossLine(1)).toBe('1 photo still waiting to send will be lost.')
    expect(outboxLossLine(3)).toBe('3 photos still waiting to send will be lost.')
  })
})

describe('deleted members', () => {
  it('reads "Deleted member" and gets ids no real user has', () => {
    expect(DELETED_MEMBER_NAME).toBe('Deleted member')
    expect(isDeletedMemberId(deletedMemberId(2))).toBe(true)
    expect(isDeletedMemberId('8f1c2a4e-0000-4000-a000-000000000001')).toBe(false)
  })
})

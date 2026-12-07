import { runAccountDeletion, type AccountDeletionSteps } from '@/data/account'

function steps(overrides: Partial<AccountDeletionSteps> = {}) {
  const calls: string[] = []
  const all: AccountDeletionSteps = {
    deleteAccount: vi.fn(async () => {
      calls.push('delete')
    }),
    clearPersistedCache: vi.fn(async () => {
      calls.push('cache')
    }),
    clearOutbox: vi.fn(async () => {
      calls.push('outbox')
    }),
    clearDeviceState: vi.fn(() => {
      calls.push('device')
    }),
    signOut: vi.fn(async (options?: { scope?: 'local' | 'global' }) => {
      calls.push(`signOut:${options?.scope ?? 'local'}`)
    }),
    endLocalSession: vi.fn(() => {
      calls.push('endLocal')
    }),
    ...overrides,
  }
  return { all, calls }
}

describe('runAccountDeletion', () => {
  it('deletes, then clears the saved cache, the outbox and device state, then signs out globally', async () => {
    const { all, calls } = steps()
    await runAccountDeletion(all)
    expect(calls).toEqual(['delete', 'cache', 'outbox', 'device', 'signOut:global'])
  })

  it('clears nothing when the deletion fails', async () => {
    const { all, calls } = steps({
      deleteAccount: vi.fn(async () => {
        throw new Error('network')
      }),
    })
    await expect(runAccountDeletion(all)).rejects.toThrow('network')
    expect(calls).toEqual([])
  })

  it('keeps going when a local clean-up step fails', async () => {
    const { all, calls } = steps({
      clearPersistedCache: vi.fn(async () => {
        throw new Error('idb')
      }),
    })
    await runAccountDeletion(all)
    expect(calls).toEqual(['delete', 'outbox', 'device', 'signOut:global'])
  })

  it('falls back to signing this device out when the global sign-out fails', async () => {
    const calls: string[] = []
    const { all } = steps({
      signOut: vi.fn(async (options?: { scope?: 'local' | 'global' }) => {
        calls.push(options?.scope ?? 'local')
        if (options?.scope === 'global') throw new Error('gone')
      }),
    })
    await runAccountDeletion(all)
    expect(calls).toEqual(['global', 'local'])
  })

  it('ends the local session when no sign-out goes through, and survives a device-state error', async () => {
    const { all, calls } = steps({
      clearDeviceState: vi.fn(() => {
        throw new Error('storage')
      }),
      signOut: vi.fn(async () => {
        throw new Error('down')
      }),
    })
    await runAccountDeletion(all)
    expect(calls).toEqual(['delete', 'cache', 'outbox', 'endLocal'])
  })

  it('falls back to this device when the global sign-out hangs', async () => {
    const scopes: string[] = []
    const { all } = steps({
      signOut: vi.fn((options?: { scope?: 'local' | 'global' }) => {
        scopes.push(options?.scope ?? 'local')
        return options?.scope === 'global' ? new Promise<void>(() => {}) : Promise.resolve()
      }),
    })
    await runAccountDeletion(all, 10)
    expect(scopes).toEqual(['global', 'local'])
  })

  it('ends the local session when both sign-outs hang', async () => {
    const { all, calls } = steps({ signOut: vi.fn(() => new Promise<void>(() => {})) })
    await runAccountDeletion(all, 10)
    expect(calls).toEqual(['delete', 'cache', 'outbox', 'device', 'endLocal'])
  })
})

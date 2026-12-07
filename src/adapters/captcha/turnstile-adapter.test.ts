import {
  createTurnstileAdapter,
  resetTurnstileLoader,
  TURNSTILE_SCRIPT_URL,
  type TurnstileApi,
} from '@/adapters/captcha/turnstile-adapter'

type RenderOptions = Parameters<TurnstileApi['render']>[1]

/** A stand-in for window.turnstile that records each render and lets the test answer it. */
function installFakeTurnstile() {
  const renders: { container: HTMLElement; options: RenderOptions; id: string }[] = []
  const api: TurnstileApi = {
    render: vi.fn((container: HTMLElement, options: RenderOptions) => {
      const id = `w${renders.length + 1}`
      renders.push({ container, options, id })
      return id
    }),
    remove: vi.fn(),
  }
  window.turnstile = api
  return { api, renders }
}

afterEach(() => {
  delete window.turnstile
  resetTurnstileLoader()
  document.head.querySelectorAll('script').forEach((script) => script.remove())
})

describe('createTurnstileAdapter (Story 7.3)', () => {
  it('is off without a site key and never renders', async () => {
    const { api } = installFakeTurnstile()
    const adapter = createTurnstileAdapter({ siteKey: '  ' })
    expect(adapter.enabled).toBe(false)
    await expect(adapter.getToken(document.createElement('div'))).rejects.toThrow('captcha_off')
    expect(api.render).not.toHaveBeenCalled()
  })

  it('renders a managed, interaction-only widget and resolves with its token', async () => {
    const { renders } = installFakeTurnstile()
    const adapter = createTurnstileAdapter({ siteKey: 'site-1' })
    expect(adapter.enabled).toBe(true)
    const container = document.createElement('div')
    const token = adapter.getToken(container)
    await vi.waitFor(() => expect(renders).toHaveLength(1))
    const options = renders[0]?.options
    expect(options).toMatchObject({
      sitekey: 'site-1',
      appearance: 'interaction-only',
      retry: 'never',
    })
    options?.callback?.('tok-abc')
    await expect(token).resolves.toBe('tok-abc')
  })

  it.each([
    ['error-callback', 'turnstile_error'],
    ['expired-callback', 'turnstile_expired'],
    ['timeout-callback', 'turnstile_timeout'],
  ] as const)('%s rejects the request', async (callback, reason) => {
    const { renders } = installFakeTurnstile()
    const adapter = createTurnstileAdapter({ siteKey: 'site-1' })
    const token = adapter.getToken(document.createElement('div'))
    await vi.waitFor(() => expect(renders).toHaveLength(1))
    const handler = renders[0]?.options[callback] as (() => void) | undefined
    handler?.()
    await expect(token).rejects.toThrow(reason)
  })

  it('a widget that never answers times out', async () => {
    installFakeTurnstile()
    const adapter = createTurnstileAdapter({ siteKey: 'site-1', tokenTimeoutMs: 20 })
    await expect(adapter.getToken(document.createElement('div'))).rejects.toThrow(
      'turnstile_timeout',
    )
  })

  it('each request removes the earlier widget in that container (a fresh token per tap)', async () => {
    const { api, renders } = installFakeTurnstile()
    const adapter = createTurnstileAdapter({ siteKey: 'site-1' })
    const container = document.createElement('div')
    const first = adapter.getToken(container)
    await vi.waitFor(() => expect(renders).toHaveLength(1))
    renders[0]?.options.callback?.('tok-1')
    await first
    const second = adapter.getToken(container)
    await vi.waitFor(() => expect(renders).toHaveLength(2))
    expect(api.remove).toHaveBeenCalledWith('w1')
    renders[1]?.options.callback?.('tok-2')
    await expect(second).resolves.toBe('tok-2')
  })

  it('loads the script once, explicitly rendered, and rejects when it cannot load', async () => {
    const adapter = createTurnstileAdapter({ siteKey: 'site-1' })
    const pending = adapter.getToken(document.createElement('div'))
    const script = document.head.querySelector<HTMLScriptElement>('script')
    expect(script?.src).toBe(TURNSTILE_SCRIPT_URL)
    script?.dispatchEvent(new Event('error'))
    await expect(pending).rejects.toThrow('turnstile_load_failed')
    expect(document.head.querySelector('script')).toBeNull()
  })

  it('a script that never loads times out', async () => {
    const adapter = createTurnstileAdapter({ siteKey: 'site-1', loadTimeoutMs: 20 })
    await expect(adapter.getToken(document.createElement('div'))).rejects.toThrow(
      'turnstile_load_timeout',
    )
  })

  it('once the script loads, the widget renders', async () => {
    const adapter = createTurnstileAdapter({ siteKey: 'site-1' })
    const pending = adapter.getToken(document.createElement('div'))
    const script = document.head.querySelector<HTMLScriptElement>('script')
    const { renders } = installFakeTurnstile()
    script?.dispatchEvent(new Event('load'))
    await vi.waitFor(() => expect(renders).toHaveLength(1))
    renders[0]?.options.callback?.('tok-loaded')
    await expect(pending).resolves.toBe('tok-loaded')
  })
})

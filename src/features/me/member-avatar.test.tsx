import { render } from '@testing-library/react'
import { MemberAvatar } from '@/features/me/member-avatar'
import { createFakeBackend, withBackend } from '@/test/fake-backend'

describe('MemberAvatar', () => {
  it('a deleted member (Story 7.2) is a plain circle: no initial, no photo', () => {
    const backend = createFakeBackend()
    const { container } = render(
      withBackend(
        backend,
        <>
          <div data-testid="deleted">
            <MemberAvatar id="deleted:0" name="Deleted member" avatarPath="u-1/a.webp" />
          </div>
          <div data-testid="real">
            <MemberAvatar id="u-2" name="Jo" avatarPath={null} />
          </div>
        </>,
      ),
    )
    const deleted = container.querySelector('[data-testid="deleted"] [data-fill]')
    const real = container.querySelector('[data-testid="real"] [data-fill]')
    expect(deleted).toBeInTheDocument()
    expect(deleted).toHaveTextContent('')
    expect(container.querySelector('[data-testid="deleted"] img')).toBeNull()
    expect(real).toHaveTextContent('J')
  })
})

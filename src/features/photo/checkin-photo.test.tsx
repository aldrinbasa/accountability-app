import { render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { CheckinPhoto } from '@/features/photo/checkin-photo'
import { createFakeBackend, FAKE_PHOTO_ORIGIN, withBackend } from '@/test/fake-backend'

const signed = (path: string) => `${FAKE_PHOTO_ORIGIN}/sign/${path}?token=t`

function renderPhoto(fullPrunedAt: string | null, variant: 'polaroid' | 'viewer') {
  const backend = createFakeBackend()
  render(
    withBackend(
      backend,
      <div style={{ aspectRatio: '4 / 3', position: 'relative' }}>
        <CheckinPhoto
          item={{ groupId: 'group-1', id: 'checkin-1', fullPrunedAt }}
          alt="Ada's run"
          variant={variant}
        />
      </div>,
    ),
  )
  return backend
}

// Story 7.1 (UX-DR136): after retention removes the 1080 rendition, every surface asks for the 360
// only, and the srcset lists only the 360.
describe('CheckinPhoto after the 1080 is pruned', () => {
  for (const variant of ['polaroid', 'viewer'] as const) {
    it(`${variant}: requests only the 360 and sets no srcset`, async () => {
      const backend = renderPhoto('2027-06-01T12:00:00Z', variant)
      const image = await screen.findByRole('img', { name: "Ada's run" })
      expect(image.getAttribute('src')).toBe(signed('group-1/checkin-1/360.webp'))
      expect(image.hasAttribute('srcset')).toBe(false)
      expect(image.hasAttribute('sizes')).toBe(false)
      expect(backend.signCheckinPhotos).toHaveBeenCalledWith(['group-1/checkin-1/360.webp'])
      expect(backend.signCheckinPhotos).not.toHaveBeenCalledWith(
        expect.arrayContaining(['group-1/checkin-1/1080.webp']),
      )
    })
  }

  it('a photo that still has its 1080 lists both renditions', async () => {
    renderPhoto(null, 'polaroid')
    const image = await screen.findByRole('img', { name: "Ada's run" })
    await waitFor(() =>
      expect(image.getAttribute('srcset')).toBe(
        `${signed('group-1/checkin-1/360.webp')} 360w, ${signed('group-1/checkin-1/1080.webp')} 1080w`,
      ),
    )
  })
})

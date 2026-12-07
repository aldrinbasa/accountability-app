import { encodeFullRendition } from '@/data/checkin'
import { createFakeEncoder } from '@/test/fake-image-encoder'

/** Story 7.3: the 1080 px rendition is encoded again at 0.7, then 0.6, while over 1 MB. */

const MB = 1_048_576

function blobOf(size: number): Blob {
  return new Blob([new Uint8Array(size)], { type: 'image/webp' })
}

function encoderReturning(...sizes: number[]) {
  const encoder = createFakeEncoder()
  for (const size of sizes) encoder.encodeWebp.mockResolvedValueOnce(blobOf(size))
  return encoder
}

const canvas = document.createElement('canvas')

describe('encodeFullRendition', () => {
  it('keeps the first encode at 0.8 when it fits (exactly 1 MB fits)', async () => {
    const encoder = encoderReturning(MB)
    expect((await encodeFullRendition(encoder, canvas)).size).toBe(MB)
    expect(encoder.encodeWebp.mock.calls.map(([, edge, quality]) => [edge, quality])).toEqual([
      [1080, 0.8],
    ])
  })

  it('re-encodes at 0.7 when the first is over 1 MB', async () => {
    const encoder = encoderReturning(MB + 1, 900_000)
    expect((await encodeFullRendition(encoder, canvas)).size).toBe(900_000)
    expect(encoder.encodeWebp.mock.calls.map(([, , quality]) => quality)).toEqual([0.8, 0.7])
  })

  it('then at 0.6', async () => {
    const encoder = encoderReturning(MB + 5, MB + 1, 800_000)
    expect((await encodeFullRendition(encoder, canvas)).size).toBe(800_000)
    expect(encoder.encodeWebp.mock.calls.map(([, , quality]) => quality)).toEqual([0.8, 0.7, 0.6])
  })

  it('still too big at 0.6: rejects (the normal send-failure path)', async () => {
    const encoder = encoderReturning(MB + 5, MB + 3, MB + 1)
    await expect(encodeFullRendition(encoder, canvas)).rejects.toThrow('photo_too_large')
    expect(encoder.encodeWebp).toHaveBeenCalledTimes(3)
  })
})

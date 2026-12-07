import assert from 'node:assert/strict'
import test from 'node:test'
import { acceptablePhoto } from '../fidelity.js'

function image(width, height, pixel) {
  const data = Buffer.alloc(width * height * 3)
  for (let i = 0; i < width * height; i++) data.set(pixel(i), i * 3)
  return { data, info: { width, height, channels: 3 } }
}

test('rejects a tint even on a single pixel with no edges to score', () => {
  const gray = image(1, 1, () => [128, 128, 128])
  const tinted = image(1, 1, () => [128, 128, 136])
  assert.equal(acceptablePhoto(gray, tinted, 80), false)
  assert.equal(acceptablePhoto(gray, gray, 100), true)
})

for (const [width, height] of [[65, 1], [1, 65]]) {
  test(`preserves a fine isoluminant colour edge in a ${width}x${height} strip`, () => {
    // Nearly constant luma throughout; smoothing just two pixels has low RMS.
    const flat = [83, 90, 125]
    const original = image(width, height, i =>
      i === 32 ? [76, 90, 145] : i === 33 ? [90, 90, 104] : flat)
    const blurred = image(width, height, () => flat)
    assert.equal(acceptablePhoto(original, blurred, 80), false)
  })
}

test('allows tiny rounding errors on both sides of a sharp edge', () => {
  const level = i => i % 2 ? 220 : 40
  const ref = image(6, 3, i => [level(i), 104, 200])
  const encoded = image(6, 3, i => [level(i) + (i % 2 ? -1 : 1), 105, 199])
  assert.equal(acceptablePhoto(ref, encoded, 100), true)
})

test('higher requested quality is stricter about systematic colour errors', () => {
  const ref = image(4, 3, () => [100, 100, 100])
  const shifted = image(4, 3, () => [104, 100, 100])
  assert.equal(acceptablePhoto(ref, shifted, 60), true)
  assert.equal(acceptablePhoto(ref, shifted, 90), false)
})

test('rejects substantial colour errors even when they average to zero', () => {
  const ref = image(8, 8, () => [128, 128, 128])
  const banded = image(8, 8, i => [128, i < 32 ? 145 : 111, 128])
  assert.equal(acceptablePhoto(ref, banded, 80), false)
})

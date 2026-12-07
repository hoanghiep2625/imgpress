import assert from 'node:assert/strict'
import test from 'node:test'
import { zipSync, unzipSync } from 'fflate'
import { createZip, outputName } from '../../client/archive.mjs'

test('ZIP retains every converted image, including one already named with a suffix', async () => {
  const inputs = [
    ['photo.png', Uint8Array.of(0, 255, 17)],
    ['photo.jpg', Uint8Array.of(23, 0, 30)],
    ['photo (2).png', Uint8Array.of(42, 255)]
  ]
  const results = inputs.map(([filename, bytes]) => {
    const blob = new Blob([bytes], { type: 'image/webp' })
    return { name: outputName(filename, blob.type), blob }
  })
  const archive = await createZip(results, zipSync)
  const entries = unzipSync(new Uint8Array(await archive.arrayBuffer()))
  assert.deepEqual(entries, {
    'photo.webp': inputs[0][1],
    'photo (3).webp': inputs[1][1],
    'photo (2).webp': inputs[2][1]
  })
})

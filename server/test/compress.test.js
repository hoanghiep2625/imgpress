import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import http from 'node:http'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import sharp from 'sharp'

async function start(t, overrides = {}) {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: new URL('../', import.meta.url),
    env: { ...process.env, PORT: '0', MAX_ACTIVE_JOBS: '1', MAX_FILE_SIZE_MB: '1',
      COMPRESS_TIMEOUT_MS: '5000', ...overrides },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return
    const exited = once(child, 'exit')
    child.kill()
    await exited
  })
  for await (const line of createInterface({ input: child.stdout })) {
    const port = /image service running on :(\d+)/.exec(line)?.[1]
    if (port) return `http://127.0.0.1:${port}/compress/one`
  }
  throw new Error('Server exited before listening')
}

function upload(url, bytes, query = '') {
  const form = new FormData()
  form.set('file', new Blob([bytes], { type: 'image/png' }), 'test.png')
  return fetch(url + query, { method: 'POST', body: form })
}

// Leave one ordinary multipart upload in flight; 100 Continue confirms the
// server has received its headers before a second client attempts admission.
async function beginUpload(t, url) {
  const req = http.request(url, { method: 'POST', headers: {
    Expect: '100-continue', 'Content-Type': 'multipart/form-data; boundary=form',
  } })
  const response = new Promise((resolve, reject) => {
    req.once('response', resolve)
    req.once('error', reject)
  })
  response.catch(() => {}) // The disconnect test intentionally aborts this request.
  t.after(() => req.destroy())
  const accepted = once(req, 'continue')
  req.flushHeaders()
  await accepted
  req.write('--form\r\nContent-Disposition: form-data; name="file"; filename="pending.png"\r\nContent-Type: image/png\r\n\r\n')
  return { req, response }
}

const png = await sharp({ create: { width: 8, height: 4, channels: 3, background: '#483721' } }).png().toBuffer()

test('returns decodable binary image with the requested format and width', async t => {
  const res = await upload(await start(t), png, '?format=webp&width=4')
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'image/webp')
  const { format, width, height } = await sharp(Buffer.from(await res.arrayBuffer())).metadata()
  assert.deepEqual([format, width, height], ['webp', 4, 2])
})

test('invalid options, invalid image and oversized upload return JSON and release the slot', async t => {
  const url = await start(t)
  for (const [input, query, status] of [[png, '?width=0', 400], ['not an image', '', 422], [new Uint8Array(1048577), '', 413]]) {
    const res = await upload(url, input, query)
    assert.equal(res.status, status)
    assert.equal(typeof (await res.json()).error, 'string')
  }
  assert.equal((await upload(url, png)).status, 200)
})

test('a stalled upload occupies capacity, times out and releases its slot', async t => {
  const url = await start(t, { COMPRESS_TIMEOUT_MS: '500' })
  const { req, response } = await beginUpload(t, url)
  const busy = await upload(url, png)
  assert.equal(busy.status, 503)
  assert.equal(typeof (await busy.json()).error, 'string')
  const timedOut = await response
  assert.equal(timedOut.statusCode, 504)
  let body = ''
  for await (const chunk of timedOut) body += chunk
  assert.equal(typeof JSON.parse(body).error, 'string')
  req.destroy()
  assert.equal((await upload(url, png)).status, 200)
})

test('abandoning an upload frees admission without waiting for its timeout', async t => {
  const url = await start(t, { COMPRESS_TIMEOUT_MS: '30000' })
  const { req } = await beginUpload(t, url)
  assert.equal((await upload(url, png)).status, 503)
  req.destroy()
  // TCP close and the next request can arrive on different event-loop turns.
  let res
  for (let i = 0; i < 30; i++) {
    res = await upload(url, png)
    if (res.status !== 503) break
    await res.arrayBuffer()
    await delay(10)
  }
  assert.equal(res.status, 200)
})

test('Smart shrinks a transparent graphic without altering even its one-pixel lines', async t => {
  const url = await start(t)
  const width = 144, height = 80
  const pixels = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = 4 * (y * width + x)
      pixels[i] = x % 12 === 0 ? 245 : 35
      pixels[i + 1] = y % 7 === 0 ? 240 : 0
      pixels[i + 2] = 155
      pixels[i + 3] = [0, 128, 255][Math.floor(x / 48)]
    }
  }
  const input = await sharp(pixels, { raw: { width, height, channels: 4 } }).png({ compressionLevel: 0 }).toBuffer()
  const res = await upload(url, input, '?format=smart&width=original&quality=10')
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'image/webp')
  const output = Buffer.from(await res.arrayBuffer())
  assert.ok(output.length < input.length)
  assert.deepEqual(await sharp(output).raw().toBuffer(), pixels)
})

test('Smart retains the JPEG when lossy chroma subsampling destroys fine coloured lines', async t => {
  const width = 160, height = 96
  const pixels = Buffer.alloc(width * height * 3)
  for (let i = 0; i < width * height; i++) {
    pixels[i * 3] = i % 2 ? 255 : 0
    pixels[i * 3 + 1] = i % 2 ? 0 : 118
    pixels[i * 3 + 2] = i % 2 ? 0 : 220
  }
  const jpeg = await sharp(pixels, { raw: { width, height, channels: 3 } }).jpeg({ quality: 98, chromaSubsampling: '4:4:4' }).toBuffer()
  const res = await upload(await start(t), jpeg, '?format=smart&width=original&quality=10')
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'image/jpeg')
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), jpeg)
})

test('Smart respects requested dimensions, and leaves already-encoded WebP alone without a resize', async t => {
  const url = await start(t)
  const photo = await sharp({ create: { width: 768, height: 512, channels: 3, background: '#9381be' } }).jpeg().toBuffer()
  const res = await upload(url, photo, '?format=smart&width=600')
  assert.equal(res.status, 200)
  const bytes = Buffer.from(await res.arrayBuffer())
  const { width, height, format } = await sharp(bytes).metadata()
  assert.deepEqual([width, height, format], [600, 400, 'webp'])
  const again = await upload(url, bytes, '?format=smart&width=original')
  assert.equal(again.headers.get('content-type'), 'image/webp')
  assert.deepEqual(Buffer.from(await again.arrayBuffer()), bytes)
})

import dotenv from 'dotenv'
import http from 'http'
import express from 'express'
import multer from 'multer'
import sharp from 'sharp'
import path from 'path'
import { fileURLToPath } from 'url'
import { smartCompress } from './smart.js'

dotenv.config()

const __dirname = path.dirname(fileURLToPath(import.meta.url))

function positiveIntegerSetting(name, fallback, max = Number.MAX_SAFE_INTEGER) {
  const value = Number(process.env[name] ?? fallback)
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new Error(`${name} must be an integer between 1 and ${max}`)
  }
  return value
}

const config = {
  PORT: parseInt(process.env.PORT || '3000'),
  SERVER_TIMEOUT_MS: parseInt(process.env.SERVER_TIMEOUT_MS || '300000'),
  KEEP_ALIVE_TIMEOUT_MS: parseInt(process.env.KEEP_ALIVE_TIMEOUT_MS || '360000'),
  HEADERS_TIMEOUT_MS: parseInt(process.env.HEADERS_TIMEOUT_MS || '361000'),
  MAX_IMAGE_SIDE_PX: parseInt(process.env.MAX_IMAGE_SIDE_PX || '20000'),
  MAX_IMAGE_MEGAPIXELS: parseInt(process.env.MAX_IMAGE_MEGAPIXELS || '200'),
  MAX_FILE_SIZE_MB: parseInt(process.env.MAX_FILE_SIZE_MB || '50'),
  MAX_FILES: parseInt(process.env.MAX_FILES || '20'),
  MAX_ACTIVE_JOBS: positiveIntegerSetting('MAX_ACTIVE_JOBS', 2),
  COMPRESS_TIMEOUT_MS: positiveIntegerSetting('COMPRESS_TIMEOUT_MS', 300000, 3600000),
  DEFAULT_QUALITY: parseInt(process.env.DEFAULT_QUALITY || '80'),
  DEFAULT_WIDTH: parseInt(process.env.DEFAULT_WIDTH || '1600'),
  DITHER_MAX: parseFloat(process.env.DITHER_MAX || '0.7'),
  DITHER_MIN: parseFloat(process.env.DITHER_MIN || '0.3'),
  SHARP_CONCURRENCY: parseInt(process.env.SHARP_CONCURRENCY || '0'),
}

const app = express()

const uploadFile = multer({
  limits: {
    fileSize: config.MAX_FILE_SIZE_MB * 1024 * 1024,
    files: config.MAX_FILES,
    fields: 0 // compression options belong in the query, not in buffered multipart fields
  }
}).single('file')

sharp.cache(false)
sharp.concurrency(config.SHARP_CONCURRENCY)

const MAX_SIDE_PX = config.MAX_IMAGE_SIDE_PX
const MAX_MEGAPIXELS = config.MAX_IMAGE_MEGAPIXELS

const MIME_TO_FORMAT = {
  'image/jpeg': 'jpeg', 'image/jpg': 'jpeg',
  'image/png':  'png',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/gif':  'gif',
  'image/tiff': 'jpeg', 'image/bmp': 'jpeg',
  'image/heic': 'jpeg', 'image/heif': 'jpeg',
}

let activeJobs = 0

function parseNumber(value, fallback) {
  const n = Number(value)
  return Number.isNaN(n) ? fallback : n
}

async function analyzeImage(buffer) {
  const meta = await sharp(buffer, { failOn: 'none' }).metadata()
  const swapped = [5, 6, 7, 8].includes(meta.orientation)

  const w = meta.width  ?? 0
  const h = meta.height ?? 0

  if (w > MAX_SIDE_PX || h > MAX_SIDE_PX) {
    throw new Error(`Image too large: ${w}×${h}px (max ${MAX_SIDE_PX}px per side)`)
  }
  if (w * h > MAX_MEGAPIXELS * 1_000_000) {
    throw new Error(`Image too large: ${(w * h / 1_000_000).toFixed(0)}MP (max ${MAX_MEGAPIXELS}MP)`)
  }

  return {
    width: swapped ? h : w,
    height: swapped ? w : h,
    depth: meta.depth,
    space: meta.space,
    hasProfile: meta.hasProfile,
    compression: meta.compression,
    hasAlpha: meta.hasAlpha ?? false,
    isAnimated: (meta.pages ?? 1) > 1,
    format: meta.format
  }
}

// Some PNG loaders expose only the default frame of APNG. acTL must precede IDAT.
function isAnimatedPng(buffer) {
  for (let offset = 8; offset + 12 <= buffer.length;) {
    const type = buffer.readUInt32BE(offset + 4)
    if (type === 0x6163544c) return true // acTL
    if (type === 0x49444154) break // IDAT
    offset += 12 + buffer.readUInt32BE(offset)
  }
  return false
}

async function compressSmart(buffer, info, options, secondsLeft) {
  const resized = options.width !== null && options.width < info.width
  const width = resized ? options.width : info.width
  const height = resized ? Math.max(1, Math.round(info.height * width / info.width)) : info.height
  const format = info.format === 'heif' && info.compression === 'av1' ? 'avif' : info.format
  const apng = format === 'png' && isAnimatedPng(buffer)
  if (!apng && !info.isAnimated && ['jpeg', 'png'].includes(format) &&
      info.depth === 'uchar' && !info.hasProfile && ['srgb', 'b-w'].includes(info.space) &&
      Math.max(width, height) <= 16383) {
    return smartCompress(buffer, info, options, secondsLeft)
  }

  // Avoid generational loss, profile changes and dropped animation frames.
  if (!resized && ['jpeg', 'png', 'webp', 'gif', 'avif'].includes(format)) {
    return { buffer, mime: `image/${format}` }
  }
  if (apng && !info.isAnimated) throw new Error('Smart cannot resize animated PNG without losing frames')
  const outputFormat = info.isAnimated ? (format === 'gif' ? 'gif' : 'webp')
    : ['png', 'jpeg', 'avif', 'webp', 'gif'].includes(format) ? format
    : info.hasAlpha ? 'png' : 'jpeg'
  return compressImage(buffer, info, { ...options, format: outputFormat, pngMode: 'lossless' }, secondsLeft())
}


function smartDither(q) {
  const ditherMax = config.DITHER_MAX
  const ditherMin = config.DITHER_MIN
  const raw = ditherMax - (q / 100) * (ditherMax - ditherMin)
  return parseFloat(Math.max(ditherMin, Math.min(ditherMax, raw)).toFixed(2))
}
async function compressImage(buffer, info, { quality, width, preset, pngMode, auto, format }, timeoutSeconds) {
  if (auto && info.isAnimated && !['gif', 'webp'].includes(format)) format = 'webp'
  const q = Math.round(quality)
  const resized = width !== null && info.width > width
  const effort = { fast: 2, balanced: 4, smallest: 6 }[preset]

  if (info.isAnimated && !['gif', 'webp'].includes(format)) {
    throw new Error('Animated images require GIF or WebP output')
  }
  if (info.hasAlpha && format === 'jpeg') {
    throw new Error('JPEG does not support transparency; choose PNG, WebP or AVIF')
  }

  let pipeline = sharp(buffer, { failOn: 'none', animated: info.isAnimated }).autoOrient()
  if (resized) {
    pipeline = pipeline.resize({ width, withoutEnlargement: true, kernel: sharp.kernel.lanczos3 })
  }
  pipeline = pipeline.toColorspace('srgb')
  let mime
  if (format === 'jpeg' || format === 'jpg') {
    pipeline = pipeline.jpeg({ quality: q, mozjpeg: preset !== 'fast', progressive: true })
    mime = 'image/jpeg'
  } else if (format === 'png') {
    pipeline = pipeline.png({ compressionLevel: preset === 'fast' ? 3 : preset === 'balanced' ? 6 : 9,
      adaptiveFiltering: preset !== 'fast', palette: pngMode === 'palette',
      ...(pngMode === 'palette' ? { quality: q, effort: preset === 'fast' ? 1 : preset === 'balanced' ? 5 : 10, dither: smartDither(q) } : {}) })
    mime = 'image/png'
  } else if (format === 'avif') {
    pipeline = pipeline.avif({ quality: q, effort, chromaSubsampling: '4:2:0' })
    mime = 'image/avif'
  } else if (format === 'gif') {
    pipeline = pipeline.gif({ effort: preset === 'fast' ? 1 : preset === 'balanced' ? 5 : 10, dither: smartDither(q) })
    mime = 'image/gif'
  } else {
    pipeline = pipeline.webp({ quality: q, alphaQuality: Math.min(q + 5, 100), smartSubsample: true, effort })
    mime = 'image/webp'
  }

  const output = await pipeline.timeout({ seconds: timeoutSeconds }).toBuffer()
  if (auto && !resized && info.format === format && output.length >= buffer.length) {
    return { buffer, mime }
  }
  return { buffer: output, mime }
}

// ─── CORS ─────────────────────────────────────────────────────────────────────

app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
  if (req.method === 'OPTIONS') return res.sendStatus(204)
  next()
})


app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, '../client/index.html'))
})

const zipModule = fileURLToPath(import.meta.resolve('fflate/browser'))
app.get('/vendor/fflate.mjs', (req, res) => res.sendFile(zipModule))

app.use(express.static(path.join(__dirname, '../client')))


app.post('/compress/one', async (req, res) => {
  if (activeJobs >= config.MAX_ACTIVE_JOBS) {
    return res.set('Connection', 'close').status(503).json({ error: 'Compression capacity is full' })
  }
  activeJobs++
  const socket = req.socket
  const responseClosed = new Promise(resolve => {
    function done() {
      res.off('close', done)
      socket.off('close', done)
      // An early response can finish before the multipart parser sees EOF.
      if (!req.complete) req.destroy()
      resolve()
    }
    res.once('close', done) // normal finish or disconnect
    socket.once('close', done) // also covers an HTTP/1 pipelined response awaiting its socket
  })
  const deadline = performance.now() + config.COMPRESS_TIMEOUT_MS
  function expire() {
    if (socket.destroyed || res.destroyed || res.writableFinished) return
    // Once binary delivery starts the status cannot change. Stop a stalled write.
    if (res.headersSent) return res.destroy()
    // Close after flushing the JSON, also terminating any incomplete multer upload.
    res.set('Connection', 'close').status(504).json({ error: 'Compression request timed out' })
  }
  function remainingTime() {
    if (socket.destroyed || res.destroyed || res.writableEnded) return 0
    const ms = deadline - performance.now()
    if (ms <= 0) expire()
    return Math.max(0, ms)
  }

  res.setTimeout(0) // the wall-clock deadline, rather than socket inactivity, owns this request
  const timer = setTimeout(expire, config.COMPRESS_TIMEOUT_MS)
  try {
    const uploadError = await new Promise(resolve => uploadFile(req, res, resolve))
    if (!remainingTime()) return
    if (uploadError) {
      const status = uploadError.code === 'LIMIT_FILE_SIZE' ? 413 : 400
      return res.status(status).json({ error: uploadError.message })
    }
    if (!req.file) return res.status(400).json({ error: 'file required' })

    const rawFormat = String(req.query.format || 'webp')
    const allowedFormats = ['smart', 'auto', 'webp', 'avif', 'jpeg', 'png', 'gif']
    const preset = String(req.query.preset || 'balanced')
    const pngMode = String(req.query.pngMode || 'lossless')
    const quality = parseNumber(req.query.quality ?? config.DEFAULT_QUALITY, NaN)
    const width = req.query.width === 'original' ? null : parseNumber(req.query.width ?? config.DEFAULT_WIDTH, NaN)
    if (!allowedFormats.includes(rawFormat) || !['fast', 'balanced', 'smallest'].includes(preset) ||
        !['lossless', 'palette'].includes(pngMode) || !Number.isFinite(quality) || quality < 1 || quality > 100 ||
        (width !== null && (!Number.isInteger(width) || width < 1))) {
      return res.status(400).json({ error: 'Invalid compression options' })
    }
    const format = rawFormat === 'auto' ? (MIME_TO_FORMAT[req.file.mimetype] ?? 'webp') : rawFormat
    try {
      const info = await analyzeImage(req.file.buffer)
      function secondsLeft() {
        const ms = remainingTime()
        if (!ms) throw new Error('Compression request ended')
        return Math.ceil(ms / 1000)
      }
      const options = { format, quality, width, preset, pngMode, auto: rawFormat === 'auto' }
      const { buffer, mime } = format === 'smart'
        ? await compressSmart(req.file.buffer, info, options, secondsLeft)
        : await compressImage(req.file.buffer, info, options, secondsLeft())
      if (remainingTime()) res.type(mime).set('Content-Length', String(buffer.length)).end(buffer)
    } catch (err) {
      if (!remainingTime()) return
      if (err.message.includes('timeout:')) return expire()
      res.status(422).json({ error: err.message })
    }
  } catch (err) {
    console.error(err)
    if (remainingTime()) res.status(500).json({ error: 'Compression failed' })
  } finally {
    // A timeout or disconnect can finish the response before libvips settles.
    // Conversely, a slow download can retain the output long after encoding.
    await responseClosed
    clearTimeout(timer)
    activeJobs--
  }
})

// ─── Start ────────────────────────────────────────────────────────────────────

const PORT = config.PORT
const serverTimeout = config.SERVER_TIMEOUT_MS
const keepAliveTimeout = config.KEEP_ALIVE_TIMEOUT_MS
const headersTimeout = config.HEADERS_TIMEOUT_MS

const server = http.createServer(app)

server.timeout          = serverTimeout
server.keepAliveTimeout = keepAliveTimeout
server.headersTimeout   = headersTimeout
// Let the application send JSON on an admitted request's upload deadline.
server.requestTimeout = Math.max(server.requestTimeout, headersTimeout + config.COMPRESS_TIMEOUT_MS)

server.listen(PORT, '0.0.0.0', () => {
  console.log(`image service running on :${server.address().port} (request timeout: ${server.timeout / 1000}s)`)
})
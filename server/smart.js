import sharp from 'sharp'
import { acceptablePhoto } from './fidelity.js'

const VIEW_SIDE = 512
const CROP_SIDE = 256

function outputViews(width, height) {
  if (width * height <= VIEW_SIDE * VIEW_SIDE) return [image => image]

  const scale = VIEW_SIDE / Math.max(width, height)
  const sx = Math.max(1, Math.round(width * scale)) / width
  const sy = Math.max(1, Math.round(height * scale)) / height
  const cropWidth = Math.min(width, CROP_SIDE)
  const cropHeight = Math.min(height, CROP_SIDE)
  const crop = { left: Math.floor((width - cropWidth) / 2), top: Math.floor((height - cropHeight) / 2),
    width: cropWidth, height: cropHeight }

  // Affine runs after the requested resize; a second .resize() would replace it.
  return [image => image.affine([sx, 0, 0, sy], { interpolator: sharp.interpolators.bilinear }),
    image => image.extract(crop)]
}

function photoGate(target, { width, height }, quality, render) {
  const views = outputViews(width, height).map(project => ({ project, reference: null }))
  const sample = image => render(image.raw({ depth: 'uchar' }), { resolveWithObject: true })
  return async encoded => {
    for (const view of views) {
      view.reference ??= await sample(view.project(target()))
      const decoded = await sample(view.project(sharp(encoded).toColorspace('srgb')))
      if (!acceptablePhoto(view.reference, decoded, quality)) return false
    }
    return true
  }
}

export async function smartCompress(buffer, info, { quality, width, preset }, secondsLeft) {
  const resized = width != null && width < info.width
  const effort = { fast: 2, balanced: 4, smallest: 6 }[preset]
  const target = () => {
    const image = sharp(buffer).autoOrient().toColorspace('srgb')
    if (resized) image.resize({ width, kernel: sharp.kernel.lanczos3, withoutEnlargement: true, fastShrinkOnLoad: false })
    return image
  }
  const render = (image, options) => image.timeout({ seconds: secondsLeft() }).toBuffer(options)
  const lossless = () => render(target().webp({ lossless: true, exact: true, effort }))
  const webp = data => ({ buffer: data, mime: 'image/webp' })

  if (info.format === 'png') {
    const candidate = await lossless()
    const baseline = resized ? await render(target().png({ palette: false,
      compressionLevel: { fast: 3, balanced: 6, smallest: 9 }[preset], adaptiveFiltering: preset !== 'fast' })) : buffer
    return candidate.length < baseline.length ? webp(candidate) : { buffer: baseline, mime: 'image/png' }
  }

  const q = Math.round(quality)
  let accepts
  for (let attemptQ = q; ; attemptQ = Math.min(96, q + 8)) {
    const { data, info: size } = await render(target().webp({ quality: attemptQ, smartSubsample: true, effort }),
      { resolveWithObject: true })
    if (!resized && data.length >= buffer.length) break
    accepts ??= photoGate(target, size, q, render)
    if (await accepts(data)) {
      if (!resized || data.length < buffer.length) return webp(data)
      // The original cannot satisfy the requested width. Compare against a lossless output instead.
      const baseline = await lossless()
      return webp(data.length < baseline.length ? data : baseline)
    }
    if (attemptQ !== q || preset === 'fast' || q >= 93 || data.length >= buffer.length) break
  }
  return resized ? webp(await lossless()) : { buffer, mime: 'image/jpeg' }
}

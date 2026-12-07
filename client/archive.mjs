export function outputName(filename, mime) {
  // Keep archive entries flat even if a filename contains a path separator.
  const base = filename.replace(/[/\\]/g, '_').replace(/\.[^.]+$/, '') || 'image'
  return `${base}.${mime.slice('image/'.length)}`
}

const nameKey = name => name.normalize('NFC').toLowerCase()

export async function createZip(results, zipSync) {
  // Reserve original output names first: a duplicate of photo.webp must not take
  // photo (2).webp if a later input is already named photo (2).png.
  const reserved = new Set(results.map(({ name }) => nameKey(name)))
  const used = new Set()
  const entries = Object.create(null)
  for (const { name, blob } of results) {
    let entry = name
    if (used.has(nameKey(entry))) {
      const dot = name.lastIndexOf('.')
      const base = name.slice(0, dot), ext = name.slice(dot)
      let suffix = 2
      do {
        entry = `${base} (${suffix++})${ext}`
      } while (reserved.has(nameKey(entry)) || used.has(nameKey(entry)))
    }
    used.add(nameKey(entry))
    entries[entry] = new Uint8Array(await blob.arrayBuffer())
  }
  return new Blob([zipSync(entries, { level: 0 })], { type: 'application/zip' })
}

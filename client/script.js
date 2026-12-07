import { createZip, outputName } from './archive.mjs'

const fileList = document.getElementById('file-list')
const cardTemplate = document.getElementById('file-card-template')
const qRange = document.getElementById('q-range')
const qVal = document.getElementById('quality-val')
const summary = document.getElementById('summary')
const widthSel = document.getElementById('width-sel')
const presetSel = document.getElementById('preset-sel')
const pngMode = document.getElementById('png-mode')
const dlZipBtn = document.getElementById('dl-zip-btn')
const dlLabel = document.getElementById('dl-label')
const clearLink = document.getElementById('clear-link')
const recompressBtn = document.getElementById('recompress-btn')
const dropZone = document.getElementById('drop-zone')
const fileInput = document.getElementById('file-input')

const items = []
const queue = []
const FETCH_TIMEOUT_MS = 5 * 60 * 1000
let running = false
let format = document.querySelector('.pill.active').dataset.val

function batchOptions() {
  return new URLSearchParams({
    format, quality: qRange.value, width: widthSel.value,
    preset: presetSel.value, pngMode: pngMode.value
  }).toString()
}

function markDirty() {
  if (items.length) recompressBtn.style.display = 'block'
}

qRange.addEventListener('input', () => { qVal.textContent = qRange.value; markDirty() })
widthSel.addEventListener('change', markDirty)
presetSel.addEventListener('change', markDirty)
pngMode.addEventListener('change', markDirty)
document.querySelectorAll('.pill').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelector('.pill.active').classList.remove('active')
    btn.classList.add('active')
    format = btn.dataset.val
    markDirty()
  })
})

function enqueue(item, options) {
  const job = { item, options }
  item.job = job
  queue.push(job)
}

async function drain() {
  if (running) return
  running = true
  try {
    while (queue.length) await compressOne(queue.shift())
  } finally {
    running = false
  }
}

function cancelJob(item) {
  const job = item.job
  if (!job) return
  item.job = null // Invalidate both success and error continuations before aborting.
  if (job.controller) job.controller.abort()
  else queue.splice(queue.indexOf(job), 1)
}

function resetResult(item) {
  if (!item.result) return
  setCompareOpen(item.card, false)
  item.card.querySelector('.compare-after').style.backgroundImage = ''
  URL.revokeObjectURL(item.result.previewUrl)
  item.result = null
}

recompressBtn.addEventListener('click', () => {
  const options = batchOptions()
  for (const item of items) {
    cancelJob(item)
    resetResult(item)
    item.card.querySelector('.comp').disabled = true
    item.card.querySelector('.dl').disabled = true
    item.card.querySelector('.progress-bar').hidden = false
    setStatus(item.card, 'working', 'Optimising…')
    enqueue(item, options)
  }
  recompressBtn.style.display = 'none'
  updateSummary()
  drain()
})

dropZone.addEventListener('dragover', e => { e.preventDefault(); dropZone.classList.add('drag-over') })
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag-over'))
dropZone.addEventListener('drop', e => {
  e.preventDefault()
  dropZone.classList.remove('drag-over')
  handleFiles(e.dataTransfer.files)
})
fileInput.addEventListener('change', () => { handleFiles(fileInput.files); fileInput.value = '' })

function handleFiles(files) {
  const options = batchOptions()
  for (const file of files) {
    if (items.length === 20) break
    if (!file.type.startsWith('image/')) continue
    const item = createCard(file)
    items.unshift(item)
    enqueue(item, options)
  }
  clearLink.hidden = !items.length
  drain()
}

function createCard(file) {
  const card = cardTemplate.content.firstElementChild.cloneNode(true)
  const originalUrl = URL.createObjectURL(file)
  const item = { card, file, originalUrl, job: null, result: null }
  card.querySelector('.file-thumb').src = originalUrl
  card.querySelector('.file-name').textContent = file.name
  card.querySelector('.file-size').textContent = fmtBytes(file.size)
  card.querySelector('.compare-before').style.backgroundImage = `url("${originalUrl}")`

  const wrap = card.querySelector('.compare-wrap')
  initCompareDrag(wrap)
  card.querySelector('.comp').addEventListener('click', () => setCompareOpen(card, !wrap.classList.contains('active')))
  card.querySelector('.dl').addEventListener('click', () => triggerDownload(item.result.blob, item.result.name))
  card.querySelector('.rm').addEventListener('click', () => {
    dispose(item)
    items.splice(items.indexOf(item), 1)
    updateSummary()
  })
  fileList.prepend(card)
  return item
}

function setCompareOpen(card, open) {
  card.querySelector('.compare-wrap').classList.toggle('active', open)
  const button = card.querySelector('.comp')
  button.classList.toggle('active', open)
  button.setAttribute('aria-expanded', String(open))
}

function initCompareDrag(wrap) {
  const after = wrap.querySelector('.compare-after')
  const divider = wrap.querySelector('.compare-divider')
  const handle = wrap.querySelector('.compare-handle')
  function setPosition(clientX) {
    const rect = wrap.getBoundingClientRect()
    const ratio = Math.max(0.02, Math.min(0.98, (clientX - rect.left) / rect.width))
    const percent = `${ratio * 100}%`
    after.style.clipPath = `inset(0 0 0 ${percent})`
    divider.style.left = handle.style.left = percent
  }
  wrap.addEventListener('pointerdown', e => {
    if (!e.isPrimary || e.button !== 0) return
    wrap.setPointerCapture(e.pointerId)
    setPosition(e.clientX)
  })
  wrap.addEventListener('pointermove', e => {
    if (wrap.hasPointerCapture(e.pointerId)) setPosition(e.clientX)
  })
  // Pointer capture is released automatically on pointerup, pointercancel or removal.
}

function dispose(item) {
  cancelJob(item)
  resetResult(item)
  item.card.remove()
  URL.revokeObjectURL(item.originalUrl)
}

clearLink.addEventListener('click', () => {
  for (const item of items) dispose(item)
  items.length = 0
  updateSummary()
})

async function compressOne(job) {
  const { item } = job
  const controller = new AbortController()
  job.controller = controller
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    const form = new FormData()
    form.append('file', item.file)
    const res = await fetch(`/compress/one?${job.options}`, {
      method: 'POST', body: form, signal: controller.signal
    })
    if (!res.ok) {
      const body = await res.json().catch(() => null)
      throw new Error(body?.error || `HTTP ${res.status}`)
    }
    const blob = await res.blob()
    if (item.job !== job) return
    const previewUrl = URL.createObjectURL(blob)
    item.result = { blob, name: outputName(item.file.name, blob.type), previewUrl }
    item.card.querySelector('.compare-after').style.backgroundImage = `url("${previewUrl}")`
    item.card.querySelector('.comp').disabled = false
    item.card.querySelector('.dl').disabled = false
    showSavings(item)
  } catch (err) {
    if (item.job !== job) return
    setStatus(item.card, 'error', `Failed: ${controller.signal.aborted ? 'Compression timed out' : err.message}`)
  } finally {
    clearTimeout(timer)
    if (item.job === job) {
      item.job = null
      item.card.querySelector('.progress-bar').hidden = true
      updateSummary()
    }
  }
}

function fmtBytes(bytes) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / 1048576).toFixed(2) + ' MB'
}

function setStatus(card, kind, text) {
  const status = card.querySelector('.file-status')
  const badge = document.createElement('span')
  badge.className = `badge badge-${kind}`
  badge.textContent = text
  status.replaceChildren(badge)
}

function showSavings({ card, file, result }) {
  const pct = Math.round((1 - result.blob.size / file.size) * 100)
  if (pct === 0) {
    setStatus(card, 'success', 'No size change')
    return
  }
  setStatus(card, pct > 0 ? 'success' : 'error', `${pct > 0 ? '−' : '+'}${Math.abs(pct)}%`)
  const sizes = document.createElement('span')
  sizes.className = 'size-change'
  sizes.textContent = `${fmtBytes(file.size)} → ${fmtBytes(result.blob.size)}`
  card.querySelector('.file-status').append(sizes)
}

function updateSummary() {
  clearLink.hidden = !items.length
  if (!items.length) recompressBtn.style.display = 'none'
  let count = 0, original = 0, compressed = 0
  for (const { file, result } of items) {
    if (!result) continue
    count++
    original += file.size
    compressed += result.blob.size
  }
  summary.style.display = count ? 'block' : 'none'
  if (!count) return
  const pct = Math.round((1 - compressed / original) * 100)
  document.getElementById('s-orig').textContent = fmtBytes(original)
  document.getElementById('s-comp').textContent = fmtBytes(compressed)
  document.getElementById('s-ratio').textContent = `${pct >= 0 ? '−' : '+'}${Math.abs(pct)}%`
  if (!dlZipBtn.disabled) dlLabel.textContent = count === 1 ? 'Download' : 'Download all'
}

dlZipBtn.addEventListener('click', async () => {
  // Capture the results at click time; removing a preview must not invalidate a download.
  const results = []
  for (const { result } of items) if (result) results.push(result)
  if (results.length === 1) {
    triggerDownload(results[0].blob, results[0].name)
    return
  }
  if (!results.length) return
  dlZipBtn.disabled = true
  dlLabel.textContent = 'Preparing…'
  try {
    const { zipSync } = await import('/vendor/fflate.mjs')
    const archive = await createZip(results, zipSync)
    triggerDownload(archive, `imgpress-${Date.now()}.zip`)
  } catch (err) {
    alert('Download failed: ' + err.message)
  } finally {
    dlZipBtn.disabled = false
    updateSummary()
  }
})

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
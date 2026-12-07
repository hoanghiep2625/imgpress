// Inputs are matching, size-bounded 8-bit sRGB samples from the encoder.
// Visit actual horizontal and vertical neighbours (never wrap across rows).
export function acceptablePhoto(reference, candidate, quality = 80) {
  const { width, height } = reference.info
  const source = reference.data
  const encoded = candidate.data
  const pixels = width * height
  const pitch = width * 3
  const slack = 100 - quality

  // Per-channel signed bias catches casts; RMS also catches errors that cancel.
  // Units are 8-bit code values. Q80 allows 3.2 levels of bias and 9.5 RMS.
  const biasBudget = pixels * (1.5 + 0.085 * slack)
  const squareBudget = pixels * (5.5 + 0.2 * slack) ** 2
  const lossFraction = 0.10 + 0.0035 * slack

  for (let channel = 0; channel < 3; channel++) {
    let bias = 0, squaredError = 0, edgeContrast = 0, edgeLoss = 0

    // Weight by original contrast, not image area: a small coloured detail on
    // a flat field matters. Two code levels of jitter are not meaningful blur.
    function measureEdge(before, after) {
      const contrast = Math.abs(before)
      if (contrast < 12) return
      edgeContrast += contrast
      const retained = before < 0 ? -after : after
      edgeLoss += Math.max(0, contrast - retained - 2)
    }

    for (let y = 0; y < height; y++) {
      let i = y * pitch + channel
      for (let x = 0; x < width; x++, i += 3) {
        const a = source[i], b = encoded[i]
        const error = b - a
        bias += error
        squaredError += error * error
        if (x > 0) measureEdge(a - source[i - 3], b - encoded[i - 3])
        if (y > 0) measureEdge(a - source[i - pitch], b - encoded[i - pitch])
      }
    }
    if (Math.abs(bias) > biasBudget || squaredError > squareBudget ||
        edgeLoss > lossFraction * edgeContrast) return false
  }
  return true
}

import { readFileSync, writeFileSync } from 'node:fs'
import { encodePng } from './png.mjs'

export function readU8(b, o) { return b[o] ?? 0 }
export function readU16(b, o) { return b.readUInt16LE(o) }
export function readI16(b, o) { return b.readInt16LE(o) }
export function readU32(b, o) { return b.readUInt32LE(o) }
export function readI32(b, o) { return b.readInt32LE(o) }
export function readF32(b, o) { return b.readFloatLE(o) }

export function readAscii(b, o, n) {
  let end = o
  const limit = Math.min(b.length, o + n)
  while (end < limit && b[end] !== 0) end++
  return b.toString('latin1', o, end)
}

export function readVec3(b, o) {
  return [readF32(b, o), readF32(b, o + 4), readF32(b, o + 8)]
}

export function parseMip(buffer) {
  const width = readU16(buffer, 12)
  const height = readU16(buffer, 14)
  const bitsPerPixel = readU16(buffer, 16)
  const ai = buffer.indexOf('AIF1', 0, 'latin1')
  if (ai < 0) throw new Error('AIF1 chunk not found')
  const mipCount = readU32(buffer, ai + 4)
  const hasPalette = readU32(buffer, ai + 8) === 1
  let dataOffset = ai + 20
  let palette = null
  if (hasPalette) {
    palette = buffer.subarray(dataOffset, dataOffset + 1024)
    dataOffset += 1024
  }
  return { width, height, bitsPerPixel, mipCount, hasPalette, dataOffset, palette }
}

/** Decode mip 0 into a row-major RGBA buffer (row 0 is the top of the image). */
export function decodeMip(buffer, { flip = true } = {}) {
  const info = parseMip(buffer)
  const { width, height, bitsPerPixel, dataOffset, palette } = info
  const bytesPerPixel = bitsPerPixel / 8
  const rgba = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) {
    const srcY = flip ? height - 1 - y : y
    for (let x = 0; x < width; x++) {
      const src = dataOffset + (srcY * width + x) * bytesPerPixel
      const dst = (y * width + x) * 4
      if (bitsPerPixel === 8) {
        const p = buffer[src] * 4
        rgba[dst] = palette[p + 2]
        rgba[dst + 1] = palette[p + 1]
        rgba[dst + 2] = palette[p]
        rgba[dst + 3] = palette[p + 3]
      } else if (bitsPerPixel === 24) {
        rgba[dst] = buffer[src + 2]
        rgba[dst + 1] = buffer[src + 1]
        rgba[dst + 2] = buffer[src]
        rgba[dst + 3] = 255
      } else if (bitsPerPixel === 32) {
        rgba[dst] = buffer[src + 2]
        rgba[dst + 1] = buffer[src + 1]
        rgba[dst + 2] = buffer[src]
        rgba[dst + 3] = buffer[src + 3]
      } else {
        throw new Error(`Unsupported ${bitsPerPixel}bpp MIP`)
      }
    }
  }
  return { ...info, rgba }
}

export function mipToPng(filePath) {
  return decodeMip(readFileSync(filePath))
}

/** Decode a mip and write it to a PNG file. */
export function writeMipPng(buffer, outPath) {
  const image = decodeMip(buffer)
  writePng(outPath, image)
  return image
}

export function writePng(outPath, image) {
  writeFileSync(outPath, encodePng(image.width, image.height, image.rgba))
}

/** Index extracted files so texture/model lookups can be case-insensitive. */
export function buildFileIndex(files) {
  const byLower = new Map()
  const byMipName = new Map()
  for (const full of files) {
    const rel = full.replaceAll('\\', '/')
    const lower = rel.toLowerCase()
    byLower.set(lower, full)
    if (lower.endsWith('.mip')) {
      const name = lower.slice(lower.lastIndexOf('/') + 1, -4)
      if (!byMipName.has(name)) byMipName.set(name, [])
      byMipName.get(name).push(full)
    }
  }
  return { byLower, byMipName }
}

/**
 * Resolve a texture path embedded in a model (usually `.tga`) to a `.MIP` file.
 * The original archives ship the same texture names with a `.MIP` extension.
 */
export function resolveTexturePath(index, embeddedPath) {
  if (!embeddedPath) return null
  const normalized = embeddedPath.replaceAll('\\', '/').replace(/^game data\//i, '')
  const candidates = [
    normalized.replace(/\.tga$/i, '.mip'),
    normalized.replace(/\.tga$/i, '.MIP'),
    normalized,
  ]
  for (const candidate of candidates) {
    const hit = index.byLower.get(candidate.toLowerCase())
    if (hit) return hit
    const bare = candidate.replace(/^.*\//, '')
    const mipHit = index.byLower.get(('game data/' + candidate).toLowerCase())
    if (mipHit) return mipHit
    const base = bare.replace(/\.(tga|mip)$/i, '').toLowerCase()
    const bucket = index.byMipName.get(base)
    if (bucket && bucket.length > 0) return bucket[0]
  }
  const base = normalized.replace(/^.*\//, '').replace(/\.(tga|mip)$/i, '').toLowerCase()
  const bucket = index.byMipName.get(base)
  return bucket && bucket.length > 0 ? bucket[0] : null
}

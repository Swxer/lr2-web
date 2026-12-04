#!/usr/bin/env node
/**
 * inspect-formats.mjs
 *
 * Read-only reconnaissance for LEGO Racers 2 (ATD) binary formats.
 * Prints structure and can render candidate heightmaps to PNG for visual checks.
 *
 * Usage:
 *   node tools/inspect-formats.mjs hex <file> [offset] [length]
 *   node tools/inspect-formats.mjs strings <file> [minLen]
 *   node tools/inspect-formats.mjs wrl <file>
 *   node tools/inspect-formats.mjs wrl-types <file>
 *   node tools/inspect-formats.mjs wrl-parse <file> [class]
 *   node tools/inspect-formats.mjs tdf <file>
 *   node tools/inspect-formats.mjs tdf-hm <file> <out.png>
 *   node tools/inspect-formats.mjs tdf-probe <file> <x> <z>
 *   node tools/inspect-formats.mjs tdf-png <file> <out.png> [offset] [width] [height] [stride] [bytesPerSample]
 *   node tools/inspect-formats.mjs mip <file>
 *   node tools/inspect-formats.mjs mip-png <file> <out.png>
 *   node tools/inspect-formats.mjs md2 <file>
 *   node tools/inspect-formats.mjs md2-obj <file> <out.obj>
 *
 * Confirmed layouts are documented in docs/formats.md.
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { deflateSync } from 'node:zlib'

const argv = process.argv.slice(2)
const command = argv[0]
const file = argv[1]

function need(value, label) {
  if (value === undefined) {
    console.error(`Missing ${label}`)
    process.exit(1)
  }
  return value
}

function read(path) {
  return readFileSync(path)
}

function u8(b, o) {
  return b[o] ?? 0
}
function u16(b, o) {
  return b.readUInt16LE(o)
}
function u32(b, o) {
  return b.readUInt32LE(o)
}
function i32(b, o) {
  return b.readInt32LE(o)
}
function f32(b, o) {
  return b.readFloatLE(o)
}
function ascii(b, o, n) {
  let end = o
  const limit = Math.min(b.length, o + n)
  while (end < limit && b[end] !== 0) end++
  return b.toString('latin1', o, end)
}
function hex(b, o, n) {
  let out = ''
  const end = Math.min(b.length, o + n)
  for (let i = o; i < end; i++) {
    out += b[i].toString(16).padStart(2, '0')
    if ((i - o) % 16 === 15) out += '\n'
    else out += ' '
  }
  return out.trimEnd()
}
function asciiColumn(b, o, n) {
  let out = ''
  const end = Math.min(b.length, o + n)
  for (let i = o; i < end; i++) {
    const c = b[i]
    out += c >= 32 && c <= 126 ? String.fromCharCode(c) : '.'
  }
  return out
}

function cmdHex(path, offset = 0, length = 256) {
  const b = read(path)
  const off = Number(offset)
  const len = Number(length)
  console.log(`${path} (${b.length} bytes) offset ${off}, ${len} bytes`)
  for (let row = 0; row < len; row += 16) {
    const at = off + row
    if (at >= b.length) break
    console.log(
      `${at.toString(16).padStart(8, '0')}  ${hex(b, at, Math.min(16, b.length - at)).padEnd(47)}  ${asciiColumn(b, at, 16)}`,
    )
  }
}

function cmdStrings(path, minLen = 4) {
  const b = read(path)
  let start = -1
  const out = []
  for (let i = 0; i <= b.length; i++) {
    const c = i < b.length ? b[i] : 0
    const printable = c >= 32 && c <= 126
    if (printable && start < 0) start = i
    if (!printable && start >= 0) {
      if (i - start >= minLen) {
        out.push({ offset: start, text: b.toString('latin1', start, i) })
      }
      start = -1
    }
  }
  for (const item of out) {
    console.log(`${item.offset.toString(16).padStart(8, '0')}  ${item.text}`)
  }
  console.log(`-- ${out.length} strings --`)
}

function cmdWrl(path) {
  const b = read(path)
  console.log(`File: ${basename(path)} (${b.length} bytes)`)
  console.log(`Magic: ${b.toString('latin1', 0, 4)}  version: ${u32(b, 4)}`)

  // Show every OBMG / other 4-byte tags with the following 32-byte name field.
  const tags = new Map()
  for (let i = 0; i + 8 <= b.length; i++) {
    const tag = b.toString('latin1', i, i + 4)
    if (/^[A-Z][A-Z0-9]{3}$/.test(tag) && b[i + 4] >= 32 && b[i + 4] <= 126) {
      tags.set(tag, (tags.get(tag) ?? 0) + 1)
    }
  }
  console.log('Candidate tags:')
  for (const [tag, count] of [...tags.entries()].sort((a, b2) => b2[1] - a[1])) {
    console.log(`  ${tag} x${count}`)
  }

  console.log('\nOBMG records:')
  let offset = 0
  let index = 0
  while ((offset = b.indexOf('OBMG', offset, 'latin1')) !== -1) {
    const name = ascii(b, offset + 4, 32)
    console.log(
      `${String(index).padStart(4)} @0x${offset.toString(16)}  ${name}`,
    )
    index++
    offset += 4
  }
  console.log(`-- ${index} OBMG records --`)

  // First record field dump, to find the fixed layout.
  const first = b.indexOf('OBMG', 0, 'latin1')
  if (first >= 0) {
    console.log('\nFirst record raw:')
    cmdHex(path, first, 160)
  }
}

function png(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height)
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1)
    raw[row] = 0
    rgba.copy(raw, row + 1, y * width * 4, (y + 1) * width * 4)
  }
  const crcTable = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    crcTable[n] = c
  }
  const crc = (buf) => {
    let c = -1
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8)
    return (c ^ -1) >>> 0
  }
  const chunk = (type, data) => {
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    const typeBuf = Buffer.from(type, 'latin1')
    const crcBuf = Buffer.alloc(4)
    crcBuf.writeUInt32BE(crc(Buffer.concat([typeBuf, data])))
    return Buffer.concat([length, typeBuf, data, crcBuf])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const TDF_GRID_LINE = 32
const TDF_GRID_INFO_SIZE = 288

function parseTdf(b) {
  if (b.toString('latin1', 0, 4) !== 'TDF1') throw new Error('Not a TDF1 file')
  const numTexLayers = u32(b, 4)
  const width = u32(b, 8)
  const depth = u32(b, 12)
  const filterScale = f32(b, 16)
  const numAllocatedMipXs = u32(b, 20)
  const numMipLevels = u32(b, 24)
  const numAllocatedMipEdges = u32(b, 28)
  const numGrids = TDF_GRID_LINE * TDF_GRID_LINE
  const stepX = Math.floor(width / TDF_GRID_LINE)
  const stepY = Math.floor(depth / TDF_GRID_LINE)

  // Per-LOD point blocks: each grid stores (w*h) points of 8 bytes.
  const lods = []
  let off = 32
  let mw = stepX + 1
  let mh = stepY + 1
  for (let i = 0; i < numAllocatedMipXs; i++) {
    if (i > 0) {
      mw = Math.floor((mw - 1) / 2) + 1
      mh = Math.floor((mh - 1) / 2) + 1
    }
    const count = mw * mh * numGrids
    lods.push({ width: mw, height: mh, offset: off, bytes: count * 8 })
    off += count * 8
  }

  // Edge stitching data, stored as arrays of u16.
  const edges = []
  mw = stepX + 1
  mh = stepY + 1
  for (let i = 0; i < numMipLevels - 1 && i < 4; i++) {
    const count = (mw + mh) * 2 * numGrids
    edges.push({ width: mw, height: mh, offset: off, bytes: count * 2 })
    off += count * 2
    mw = Math.floor((mw - 1) / 2) + 1
    mh = Math.floor((mh - 1) / 2) + 1
  }

  const gridInfoOffset = off
  const gridInfoBytes = numGrids * TDF_GRID_INFO_SIZE
  off += gridInfoBytes
  const unk2 = { offset: off, bytes: 0x1000 }
  off += 0x1000
  const unk3 = { offset: off, bytes: b.length - off }

  return {
    numTexLayers,
    width,
    depth,
    filterScale,
    numAllocatedMipXs,
    numMipLevels,
    numAllocatedMipEdges,
    numGrids,
    stepX,
    stepY,
    lods,
    edges,
    gridInfoOffset,
    gridInfoBytes,
    unk2,
    unk3,
  }
}

function tdfHeightmap(b, tdf = parseTdf(b)) {
  const { width, depth, stepX, stepY, filterScale, gridInfoOffset, lods } = tdf
  const lod = lods[0]
  const heights = new Float32Array(width * depth)
  const normals = new Int8Array(width * depth * 3)
  const layers = new Uint8Array(width * depth)
  const flags = new Uint8Array(width * depth)
  let min = Infinity
  let max = -Infinity

  for (let gy = 0; gy < TDF_GRID_LINE; gy++) {
    for (let gx = 0; gx < TDF_GRID_LINE; gx++) {
      const grid = gx * TDF_GRID_LINE + gy
      const gi = gridInfoOffset + grid * TDF_GRID_INFO_SIZE
      const startX = b.readInt16LE(gi + 12)
      const startY = b.readInt16LE(gi + 14)
      const base = lod.offset + grid * lod.width * lod.height * 8
      for (let py = 0; py < lod.height; py++) {
        for (let px = 0; px < lod.width; px++) {
          const p = base + (py * lod.width + px) * 8
          const gxs = startX + px
          const gys = startY + py
          if (gxs < 0 || gys < 0 || gxs >= width || gys >= depth) continue
          const idx = gys * width + gxs
          const h = u16(b, p) * filterScale
          heights[idx] = h
          normals[idx * 3] = b.readInt8(p + 2)
          normals[idx * 3 + 1] = b.readInt8(p + 3)
          normals[idx * 3 + 2] = b.readInt8(p + 4)
          flags[idx] = b[p + 5]
          layers[idx] = u16(b, p + 6)
          if (h < min) min = h
          if (h > max) max = h
        }
      }
    }
  }
  return { heights, normals, layers, flags, width, depth, min, max, ...tdf }
}

function cmdTdf(path) {
  const b = read(path)
  const t = parseTdf(b)
  console.log(`File: ${basename(path)} (${b.length} bytes)`)
  console.log(`Magic: TDF1`)
  console.log(`  texture layers:        ${t.numTexLayers}`)
  console.log(`  terrain width x depth: ${t.width} x ${t.depth}`)
  console.log(`  height scale:          ${t.filterScale}`)
  console.log(`  allocated mip X:       ${t.numAllocatedMipXs}`)
  console.log(`  mip levels:            ${t.numMipLevels}`)
  console.log(`  allocated mip edges:   ${t.numAllocatedMipEdges}`)
  console.log(`  grids:                 ${TDF_GRID_LINE}x${TDF_GRID_LINE}, step ${t.stepX}x${t.stepY}`)
  console.log('\nSections:')
  for (let i = 0; i < t.lods.length; i++) {
    const l = t.lods[i]
    console.log(`  LOD${i} points  ${l.width}x${l.height} x ${t.numGrids} grids  @0x${l.offset.toString(16)}  ${l.bytes} bytes`)
  }
  for (let i = 0; i < t.edges.length; i++) {
    const e = t.edges[i]
    console.log(`  edges${i}       ${e.width}x${e.height} x ${t.numGrids} grids  @0x${e.offset.toString(16)}  ${e.bytes} bytes`)
  }
  console.log(`  grid info      @0x${t.gridInfoOffset.toString(16)}  ${t.gridInfoBytes} bytes`)
  console.log(`  unknown A      @0x${t.unk2.offset.toString(16)}  ${t.unk2.bytes} bytes`)
  console.log(`  unknown B      @0x${t.unk3.offset.toString(16)}  ${t.unk3.bytes} bytes`)
  const total = 32 + t.lods.reduce((s, l) => s + l.bytes, 0) + t.edges.reduce((s, e) => s + e.bytes, 0) + t.gridInfoBytes + t.unk2.bytes + t.unk3.bytes
  console.log(`  reconstructed size: ${total} / ${b.length} (${total === b.length ? 'exact' : 'MISMATCH'})`)

  const hm = tdfHeightmap(b, t)
  console.log(`\nLOD0 height range: ${hm.min} .. ${hm.max} (h = u16 * ${t.filterScale})`)
  console.log('Grid 0 texture layers:', [...b.subarray(t.gridInfoOffset + 284, t.gridInfoOffset + 288)].join(', '))
}

function cmdTdfProbe(path, xs, ys) {
  const b = read(path)
  const hm = tdfHeightmap(b)
  const { width, depth, heights } = hm
  const x = Number(xs)
  const y = Number(ys)
  console.log(`Probing TDF at world (${x}, ${y}) — terrain ${width}x${depth}`)
  const candidates = [
    ['x+256,z+256', Math.round(x + 256), Math.round(y + 256)],
    ['x+256,256-z', Math.round(x + 256), Math.round(256 - y)],
    ['256-x,z+256', Math.round(256 - x), Math.round(y + 256)],
    ['256-x,256-z', Math.round(256 - x), Math.round(256 - y)],
    ['z+256,x+256', Math.round(y + 256), Math.round(x + 256)],
    ['256-z,x+256', Math.round(256 - y), Math.round(x + 256)],
    ['z+256,256-x', Math.round(y + 256), Math.round(256 - x)],
    ['256-z,256-x', Math.round(256 - y), Math.round(256 - x)],
  ]
  for (const [label, gx, gy] of candidates) {
    if (gx < 0 || gy < 0 || gx >= width || gy >= depth) {
      console.log(`  ${label.padEnd(10)} (${gx}, ${gy}) out of range`)
      continue
    }
    const idx = gy * width + gx
    console.log(`  ${label.padEnd(10)} grid (${gx}, ${gy}) height ${heights[idx].toFixed(3)}`)
  }
}

function cmdTdfHeightPng(path, out) {
  const b = read(path)
  const hm = tdfHeightmap(b)
  const { width, depth, heights, min, max } = hm
  const rgba = Buffer.alloc(width * depth * 4)
  const range = max - min || 1
  for (let i = 0; i < heights.length; i++) {
    const g = Math.round(((heights[i] - min) / range) * 255)
    rgba[i * 4] = g
    rgba[i * 4 + 1] = g
    rgba[i * 4 + 2] = g
    rgba[i * 4 + 3] = 255
  }
  writeFileSync(out, png(width, depth, rgba))
  console.log(`Wrote ${out} (${width}x${depth}) height ${min}..${max}`)
}

function cmdTdfPng(path, out, offset, width, height, stride, bytesPerSample) {
  const b = read(path)
  const off = Number(offset)
  const w = Number(width)
  const h = Number(height)
  const s = Number(stride)
  const bps = Number(bytesPerSample)
  const rgba = Buffer.alloc(w * h * 4)
  let min = Infinity
  let max = -Infinity
  const values = new Uint32Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const at = off + y * s + x * bps
      let value = 0
      if (at + bps <= b.length) {
        value = bps === 1 ? b[at] : bps === 2 ? u16(b, at) : u32(b, at)
      }
      values[y * w + x] = value
      if (value < min) min = value
      if (value > max) max = value
    }
  }
  const range = max - min || 1
  for (let i = 0; i < values.length; i++) {
    const g = Math.round(((values[i] - min) / range) * 255)
    rgba[i * 4] = g
    rgba[i * 4 + 1] = g
    rgba[i * 4 + 2] = g
    rgba[i * 4 + 3] = 255
  }
  writeFileSync(out, png(w, h, rgba))
  console.log(`Wrote ${out} (${w}x${h}) min=${min} max=${max}`)
}

function parseMip(b) {
  const width = u16(b, 12)
  const height = u16(b, 14)
  const bitsPerPixel = u16(b, 16)
  const ai = b.indexOf('AIF1', 0, 'latin1')
  if (ai < 0) throw new Error('AIF1 chunk not found')
  const mipCount = u32(b, ai + 4)
  const hasPalette = u32(b, ai + 8) === 1
  let dataOffset = ai + 20
  let palette = null
  if (hasPalette) {
    palette = b.subarray(dataOffset, dataOffset + 1024)
    dataOffset += 1024
  }
  return { width, height, bitsPerPixel, mipCount, hasPalette, dataOffset, palette }
}

function cmdMip(path) {
  const b = read(path)
  console.log(`File: ${basename(path)} (${b.length} bytes)`)
  cmdHex(path, 0, 96)
  const info = parseMip(b)
  console.log('\nDecoded header:')
  console.log(`  width: ${info.width}`)
  console.log(`  height: ${info.height}`)
  console.log(`  bits per pixel: ${info.bitsPerPixel}`)
  console.log(`  mip count: ${info.mipCount}`)
  console.log(`  palette: ${info.hasPalette ? 'yes (256 x BGRA)' : 'no'}`)
  console.log(`  pixel data offset: 0x${info.dataOffset.toString(16)}`)

  let expected = 0
  let w = info.width
  let h = info.height
  for (let i = 0; i < info.mipCount; i++) {
    expected += w * h * (info.bitsPerPixel / 8)
    w = Math.max(1, w >> 1)
    h = Math.max(1, h >> 1)
  }
  console.log(`  mip payload bytes: ${expected}`)
  console.log(`  expected total:    ${info.dataOffset + expected}`)
  console.log(`  actual total:      ${b.length}`)
}

function cmdMipPng(path, out, flip = true) {
  const b = read(path)
  const info = parseMip(b)
  const { width, height, bitsPerPixel, dataOffset, palette } = info
  const bytesPerPixel = bitsPerPixel / 8
  const rgba = Buffer.alloc(width * height * 4)

  for (let y = 0; y < height; y++) {
    const srcY = flip ? height - 1 - y : y
    for (let x = 0; x < width; x++) {
      const src = dataOffset + (srcY * width + x) * bytesPerPixel
      const dst = (y * width + x) * 4
      if (bitsPerPixel === 8) {
        const p = b[src] * 4
        rgba[dst] = palette[p + 2]
        rgba[dst + 1] = palette[p + 1]
        rgba[dst + 2] = palette[p]
        rgba[dst + 3] = palette[p + 3]
      } else if (bitsPerPixel === 24) {
        rgba[dst] = b[src + 2]
        rgba[dst + 1] = b[src + 1]
        rgba[dst + 2] = b[src]
        rgba[dst + 3] = 255
      } else if (bitsPerPixel === 32) {
        rgba[dst] = b[src + 2]
        rgba[dst + 1] = b[src + 1]
        rgba[dst + 2] = b[src]
        rgba[dst + 3] = b[src + 3]
      } else {
        throw new Error(`Unsupported ${bitsPerPixel} bpp`)
      }
    }
  }

  writeFileSync(out, png(width, height, rgba))
  console.log(`Wrote ${out} (${width}x${height}, ${bitsPerPixel}bpp, flip=${flip})`)
}

function cmdTdfScan(path) {
  const b = read(path)
  console.log(`File: ${basename(path)} (${b.length} bytes)`)
  console.log(`Header: ${b.toString('latin1', 0, 4)} v${u32(b, 4)}  ${u32(b, 8)}x${u32(b, 12)}  scale=${f32(b, 16)}  ${u32(b, 20)},${u32(b, 24)},${u32(b, 28)}`)

  console.log('\nNon-zero byte ratio per 16 KiB:')
  const bucket = 16384
  for (let o = 0; o < b.length; o += bucket) {
    const end = Math.min(b.length, o + bucket)
    let nz = 0
    for (let i = o; i < end; i++) if (b[i] !== 0) nz++
    const ratio = (nz / (end - o)) * 100
    if (ratio > 0) {
      console.log(`  0x${o.toString(16).padStart(7, '0')}  ${ratio.toFixed(1)}%`)
    }
  }

  console.log('\nLong zero runs (>1 KiB):')
  let start = -1
  for (let i = 0; i <= b.length; i++) {
    if (i < b.length && b[i] === 0) {
      if (start < 0) start = i
    } else if (start >= 0) {
      if (i - start > 1024) {
        console.log(`  0x${start.toString(16).padStart(7, '0')} .. 0x${i.toString(16).padStart(7, '0')}  (${i - start} bytes)`)
      }
      start = -1
    }
  }

  console.log('\nMost common 8-byte patterns:')
  const counts = new Map()
  for (let o = 32; o + 8 <= b.length; o += 8) {
    const key = b.toString('hex', o, o + 8)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const sorted = [...counts.entries()].sort((a, b2) => b2[1] - a[1]).slice(0, 8)
  for (const [key, count] of sorted) {
    console.log(`  ${key}  x${count}`)
  }

  console.log('\nSample bytes:')
  for (const at of [0x20, 0x1028, 0x4b80, 0x4c00, 0x10000, 0x20000, 0x100000, 0x300000, 0x3e0000]) {
    if (at < b.length) {
      console.log(`  0x${at.toString(16).padStart(7, '0')}  ${b.toString('hex', at, Math.min(b.length, at + 32))}`)
    }
  }
}

function parseWrlRecords(b) {
  const records = []
  let o = 8 // "RC2W" + u32 version
  while (o + 36 <= b.length) {
    if (b.toString('latin1', o, o + 4) !== 'OBMG') {
      const next = b.indexOf('OBMG', o + 1, 'latin1')
      if (next < 0) break
      o = next
      continue
    }
    const cls = ascii(b, o + 4, 24)
    const flags = u32(b, o + 28)
    const dataSize = u32(b, o + 32)
    const bodyId = u32(b, o + 36)
    const name = ascii(b, o + 40, 32)
    const payloadOffset = o + 72
    const end = o + 36 + dataSize
    if (dataSize < 36 || end > b.length) {
      o += 4
      continue
    }
    records.push({ o, cls, flags, dataSize, bodyId, name, payloadOffset, end })
    o = end
  }
  return records
}

function dumpPayload(b, rec) {
  const len = rec.end - rec.payloadOffset
  console.log(`    payload ${len} bytes at 0x${rec.payloadOffset.toString(16)}`)
  for (let rel = 0; rel < len; rel += 16) {
    const at = rec.payloadOffset + rel
    const n = Math.min(16, len - rel)
    const hexPart = b.toString('hex', at, at + n).replace(/(..)/g, '$1 ').padEnd(48)
    const floats = []
    for (let k = 0; k + 4 <= n; k += 4) floats.push(f32(b, at + k).toFixed(4))
    const ints = []
    for (let k = 0; k + 4 <= n; k += 4) ints.push(u32(b, at + k))
    console.log(`    +${String(rel).padStart(3)}  ${hexPart} f[${floats.join(' ')}] u[${ints.join(' ')}]`)
  }
}

function cmdWrlParse(path, filterClass) {
  const b = read(path)
  const records = parseWrlRecords(b)
  const byClass = new Map()
  for (const r of records) {
    const e = byClass.get(r.cls) ?? { count: 0, sizes: new Map(), sample: r }
    e.count++
    e.sizes.set(r.dataSize, (e.sizes.get(r.dataSize) ?? 0) + 1)
    byClass.set(r.cls, e)
  }
  console.log(`Records: ${records.length}  payload bytes decoded exactly`)
  for (const [cls, e] of [...byClass.entries()].sort((a, b2) => b2[1].count - a[1].count)) {
    const sizes = [...e.sizes.entries()].sort((a, b2) => b2[1] - a[1]).slice(0, 3).map(([s, c]) => `${s}x${c}`).join(', ')
    console.log(`${cls.padEnd(22)} ${String(e.count).padStart(4)}  dataSizes: ${sizes}  payload: ${e.sample.dataSize - 36}`)
  }
  if (filterClass) {
    const matches = records.filter((r) => r.cls === filterClass)
    console.log(`\n=== ${filterClass} (${matches.length}) ===`)
    for (const r of matches.slice(0, 6)) {
      console.log(`  @0x${r.o.toString(16)} flags=${r.flags} dataSize=${r.dataSize} bodyId=0x${r.bodyId.toString(16)} name=${JSON.stringify(r.name)}`)
      dumpPayload(b, r)
    }
  }
}


function cmdWrlTypes(path) {
  const b = read(path)
  const offs = []
  let o = 0
  while ((o = b.indexOf('OBMG', o, 'latin1')) !== -1) {
    const name = b.toString('latin1', o + 4, o + 24).replace(/\0.*$/, '').trimEnd()
    offs.push({ o, name })
    o += 4
  }
  const types = new Map()
  for (let i = 0; i < offs.length; i++) {
    const end = i + 1 < offs.length ? offs[i + 1].o : b.length
    const entry = types.get(offs[i].name) ?? { count: 0, sizes: new Map(), first: offs[i].o }
    entry.count++
    const size = end - offs[i].o
    entry.sizes.set(size, (entry.sizes.get(size) ?? 0) + 1)
    types.set(offs[i].name, entry)
  }
  for (const [name, entry] of [...types.entries()].sort((a, b2) => b2[1].count - a[1].count)) {
    const sizes = [...entry.sizes.entries()]
      .sort((a, b2) => b2[1] - a[1])
      .slice(0, 5)
      .map(([size, count]) => `${size}x${count}`)
      .join(', ')
    console.log(`${name.padEnd(24)} ${String(entry.count).padStart(4)}  first=0x${entry.first.toString(16)}  sizes: ${sizes}`)
  }
}

function cmdWrlRecord(path, type, index = 0) {
  const b = read(path)
  let o = 0
  let found = -1
  let n = 0
  while ((o = b.indexOf('OBMG', o, 'latin1')) !== -1) {
    const name = b.toString('latin1', o + 4, o + 24).replace(/\0.*$/, '').trimEnd()
    if (name === type) {
      if (n === index) {
        found = o
        break
      }
      n++
    }
    o += 4
  }
  if (found < 0) {
    console.error(`No ${type}[${index}]`)
    process.exit(1)
  }
  const next = b.indexOf('OBMG', found + 4, 'latin1')
  const end = next < 0 ? b.length : next
  console.log(`Record ${type}[${index}] @0x${found.toString(16)} size=${end - found}`)
  console.log(`Data size field: ${u32(b, found + 32)}`)
  console.log('\nOffsets as u32 / f32:')
  for (let rel = 0; rel < end - found; rel += 4) {
    const at = found + rel
    const i = i32(b, at)
    const f = f32(b, at)
    const asciiVal = b.toString('latin1', at, Math.min(at + 4, end)).replace(/[^\x20-\x7e]/g, '.')
    console.log(
      `  +${String(rel).padStart(3)}  0x${at.toString(16).padStart(8, '0')}  ${String(i).padStart(12)}  ${String(f).padStart(14)}  ${asciiVal}`,
    )
  }
}

function parseMdl2(b) {
  const magic = b.toString('latin1', 0, 4)
  if (magic !== 'MDL2' && magic !== 'MDL1' && magic !== 'MDL0') throw new Error('Not an MDL file')
  if (magic === 'MDL0') throw new Error('MDL0 uses a different layout (not implemented here)')

  const chunkSize = u32(b, 4)
  const model = { magic, chunkSize, bitmaps: [], matprops: [], chunks: [] }
  let o = 8
  model.inertia = [f32(b, o), f32(b, o + 4), f32(b, o + 8)]
  o += 12
  model.boundingRadius = f32(b, o)
  model.distanceFades = u32(b, o + 4)
  model.hasBoundingBox = u32(b, o + 8)
  o += 12
  if (model.hasBoundingBox) {
    model.boundingBox = {
      min: [f32(b, o), f32(b, o + 4), f32(b, o + 8)],
      max: [f32(b, o + 12), f32(b, o + 16), f32(b, o + 20)],
      center: [f32(b, o + 24), f32(b, o + 28), f32(b, o + 32)],
      rotationY: f32(b, o + 36),
    }
    o += 40
  }
  model.useUniqueMaterials = u32(b, o)
  model.useUniqueTextures = u32(b, o + 4)
  model.useGenericGeometry = u32(b, o + 8)
  model.vertexBufferFlags = u32(b, o + 12)
  o += 16 + 48

  const bitmapCount = u32(b, o)
  o += 4
  for (let i = 0; i < bitmapCount; i++) {
    const path = ascii(b, o, 256)
    o += 256
    model.bitmaps.push({ path, type: u32(b, o), index: u32(b, o + 4) })
    o += 8
  }

  const matCount = u32(b, o)
  o += 4
  if (magic === 'MDL2') {
    for (let i = 0; i < matCount; i++) {
      model.matprops.push({
        ambient: [f32(b, o), f32(b, o + 4), f32(b, o + 8), f32(b, o + 12)],
        diffuse: [f32(b, o + 16), f32(b, o + 20), f32(b, o + 24), f32(b, o + 28)],
        specular: [f32(b, o + 32), f32(b, o + 36), f32(b, o + 40), f32(b, o + 44)],
        emissive: [f32(b, o + 48), f32(b, o + 52), f32(b, o + 56), f32(b, o + 60)],
        shine: f32(b, o + 64),
        alpha: f32(b, o + 68),
        alphaType: u32(b, o + 72),
        bitfield: u32(b, o + 76),
        animName: ascii(b, o + 80, 8),
      })
      o += 88
    }
  } else {
    o += matCount * 28
  }

  let co = 8 + chunkSize
  while (co + 8 <= b.length) {
    const name = b.toString('latin1', co, co + 4)
    if (name === '\0\0\0\0' || !name.trim()) break
    const size = u32(b, co + 4)
    model.chunks.push({ name, offset: co, size })
    co += 8 + size
  }
  return model
}

function parseGeo1(b, chunk) {
  let o = chunk.offset + 8
  const detailLevelCount = u32(b, o)
  o += 4
  const detailLevels = []
  for (let dl = 0; dl < detailLevelCount; dl++) {
    const detail = {
      type: u32(b, o),
      maxEdgeLength: f32(b, o + 4),
      renderGroups: [],
    }
    const renderGroupCount = u32(b, o + 8)
    o += 12 + 8
    for (let rg = 0; rg < renderGroupCount; rg++) {
      const group = {
        polygons: u16(b, o),
        vertices: u16(b, o + 2),
        material: u16(b, o + 4),
        effects: u16(b, o + 6),
      }
      o += 8 + 12
      group.effectMask = u16(b, o)
      group.renderReference = u16(b, o + 2)
      group.effects = u16(b, o + 4)
      group.custom = b[o + 6]
      group.coordinates = b[o + 7]
      o += 8
      group.blends = []
      for (let k = 0; k < 4; k++) {
        group.blends.push({ effect: u32(b, o), texture: u16(b, o + 4), coordinate: b[o + 6], tiling: b[o + 7] })
        o += 8
      }
      group.vertexOffsetVector = u32(b, o)
      group.vertexOffsetNormal = u32(b, o + 4)
      group.vertexOffsetColour = u32(b, o + 8)
      group.vertexOffsetTexcoord = u32(b, o + 12)
      group.vertexSize = u32(b, o + 16)
      group.numTexcoords = u32(b, o + 20)
      group.vertexFlags = u16(b, o + 24)
      group.vertices = u16(b, o + 26)
      group.managedBuffer = u16(b, o + 28)
      group.currentVertex = u16(b, o + 30)
      o += 32 + 8

      const vertexCount = group.vertices
      const positions = new Float32Array(vertexCount * 3)
      const normals = new Float32Array(vertexCount * 3)
      const uvs = new Float32Array(vertexCount * 2)
      const hasColor = (group.vertexFlags & 4) !== 0
      for (let v = 0; v < vertexCount; v++) {
        const p = o + v * group.vertexSize
        const po = p + group.vertexOffsetVector
        const no = p + group.vertexOffsetNormal
        const to = p + group.vertexOffsetTexcoord
        // Engine convention: stored (x, y, z) is emitted reversed in the community importer.
        positions[v * 3] = f32(b, po + 8)
        positions[v * 3 + 1] = f32(b, po + 4)
        positions[v * 3 + 2] = f32(b, po)
        normals[v * 3] = f32(b, no + 8)
        normals[v * 3 + 1] = f32(b, no + 4)
        normals[v * 3 + 2] = f32(b, no)
        uvs[v * 2] = f32(b, to)
        uvs[v * 2 + 1] = f32(b, to + 4)
      }
      o += vertexCount * group.vertexSize

      group.fillSelectable = u32(b, o)
      group.fillType = u32(b, o + 4)
      group.fillIndices = u32(b, o + 8)
      o += 12

      const indices = []
      if (group.fillType === 0) {
        for (let f = 0; f < group.polygons; f++) {
          indices.push(u16(b, o), u16(b, o + 2), u16(b, o + 4))
          o += 6
        }
      } else if (group.fillType === 1) {
        const strip = [u16(b, o), u16(b, o + 2)]
        o += 4
        for (let f = 0; f < group.polygons; f++) {
          strip.push(u16(b, o))
          o += 2
          indices.push(strip[0], strip[1], strip[2])
          strip.shift()
        }
      } else {
        throw new Error(`Unsupported fill type ${group.fillType}`)
      }
      group.positions = positions
      group.normals = normals
      group.uvs = uvs
      group.indices = indices
      detail.renderGroups.push(group)
    }
    detailLevels.push(detail)
  }
  return detailLevels
}

function cmdMd2(path) {
  const b = read(path)
  const model = parseMdl2(b)
  console.log(`File: ${basename(path)} (${b.length} bytes)`)
  console.log(`Magic: ${model.magic}  header body: ${model.chunkSize} bytes`)
  console.log(`Inertia: ${model.inertia.join(', ')}  boundingRadius: ${model.boundingRadius}`)
  if (model.boundingBox) {
    console.log(`Bounding box min: ${model.boundingBox.min.join(', ')}`)
    console.log(`Bounding box max: ${model.boundingBox.max.join(', ')}`)
    console.log(`Bounding box centre: ${model.boundingBox.center.join(', ')}  rotY: ${model.boundingBox.rotationY}`)
  }
  console.log(`\nTextures (${model.bitmaps.length}):`)
  for (const t of model.bitmaps) console.log(`  [${t.index}] type ${t.type}  ${t.path}`)
  console.log(`Material properties: ${model.matprops.length}`)
  console.log(`\nChunks:`)
  for (const c of model.chunks) console.log(`  0x${c.offset.toString(16)}  ${c.name}  ${c.size} bytes`)

  for (const chunk of model.chunks) {
    if (chunk.name !== 'GEO1') continue
    const levels = parseGeo1(b, chunk)
    console.log(`\nGEO1 detail levels: ${levels.length}`)
    for (let dl = 0; dl < levels.length; dl++) {
      const level = levels[dl]
      console.log(`  LOD ${dl}: type ${level.type}, max edge ${level.maxEdgeLength}, render groups ${level.renderGroups.length}`)
      for (let rg = 0; rg < level.renderGroups.length; rg++) {
        const g = level.renderGroups[rg]
        console.log(
          `    group ${rg}: ${g.vertices} verts, ${g.polygons} tris, tex ${g.blends[0].texture}, ` +
            `fill ${g.fillType}, stride ${g.vertexSize}, flags ${g.vertexFlags}, uv sets ${g.numTexcoords}`,
        )
      }
    }
  }
}

function cmdMd2Obj(path, out) {
  const b = read(path)
  const model = parseMdl2(b)
  const geo = model.chunks.find((c) => c.name === 'GEO1')
  if (!geo) throw new Error('No GEO1 chunk')
  const levels = parseGeo1(b, geo)
  const lines = [`# ${basename(path)}`]
  let vertexBase = 1
  const uvBase = 1
  let normalBase = 1
  for (let dl = 0; dl < levels.length; dl++) {
    for (let rg = 0; rg < levels[dl].renderGroups.length; rg++) {
      const g = levels[dl].renderGroups[rg]
      lines.push(`o LOD${dl}_group${rg}_material${g.material}`)
      for (let v = 0; v < g.vertices; v++) {
        lines.push(`v ${g.positions[v * 3]} ${g.positions[v * 3 + 1]} ${g.positions[v * 3 + 2]}`)
      }
      for (let v = 0; v < g.vertices; v++) {
        lines.push(`vt ${g.uvs[v * 2]} ${1 - g.uvs[v * 2 + 1]}`)
      }
      for (let v = 0; v < g.vertices; v++) {
        lines.push(`vn ${g.normals[v * 3]} ${g.normals[v * 3 + 1]} ${g.normals[v * 3 + 2]}`)
      }
      for (let f = 0; f < g.polygons; f++) {
        const a = g.indices[f * 3] + vertexBase
        const c = g.indices[f * 3 + 1] + vertexBase
        const d = g.indices[f * 3 + 2] + vertexBase
        const ua = g.indices[f * 3] + uvBase
        const uc = g.indices[f * 3 + 1] + uvBase
        const ud = g.indices[f * 3 + 2] + uvBase
        const na = g.indices[f * 3] + normalBase
        const nc = g.indices[f * 3 + 1] + normalBase
        const nd = g.indices[f * 3 + 2] + normalBase
        lines.push(`f ${a}/${ua}/${na} ${c}/${uc}/${nc} ${d}/${ud}/${nd}`)
      }
      vertexBase += g.vertices
      normalBase += g.vertices
    }
  }
  writeFileSync(out, lines.join('\n') + '\n')
  console.log(`Wrote ${out} (${vertexBase - 1} vertices across ${levels.length} LOD(s))`)
}

switch (command) {
  case 'hex':
    cmdHex(need(file, 'file'), argv[2], argv[3])
    break
  case 'strings':
    cmdStrings(need(file, 'file'), argv[2] ? Number(argv[2]) : 4)
    break
  case 'wrl':
    cmdWrl(need(file, 'file'))
    break
  case 'tdf':
    cmdTdf(need(file, 'file'))
    break
  case 'tdf-hm':
    cmdTdfHeightPng(need(file, 'file'), need(argv[2], 'output'))
    break
  case 'tdf-probe':
    cmdTdfProbe(need(file, 'file'), need(argv[2], 'x'), need(argv[3], 'z'))
    break
  case 'tdf-scan':
    cmdTdfScan(need(file, 'file'))
    break
  case 'tdf-png':
    cmdTdfPng(
      need(file, 'file'),
      need(argv[2], 'output'),
      argv[3] ?? 32,
      argv[4] ?? 513,
      argv[5] ?? 513,
      argv[6] ?? 513 * 2,
      argv[7] ?? 2,
    )
    break
  case 'mip':
    cmdMip(need(file, 'file'))
    break
  case 'mip-png':
    cmdMipPng(need(file, 'file'), need(argv[2], 'output'), argv[3] !== 'noflip')
    break
  case 'wrl-types':
    cmdWrlTypes(need(file, 'file'))
    break
  case 'wrl-parse':
    cmdWrlParse(need(file, 'file'), argv[2])
    break
  case 'wrl-record':
    cmdWrlRecord(need(file, 'file'), need(argv[2], 'type'), argv[3] ? Number(argv[3]) : 0)
    break
  case 'md2':
    cmdMd2(need(file, 'file'))
    break
  case 'md2-obj':
    cmdMd2Obj(need(file, 'file'), need(argv[2], 'output'))
    break
  default:
    console.log(
      'Usage: node tools/inspect-formats.mjs <hex|strings|wrl|wrl-types|wrl-record|wrl-parse|tdf|tdf-hm|tdf-scan|tdf-probe|tdf-png|mip|mip-png|md2|md2-obj> <file> [...]',
    )
}

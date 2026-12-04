import { readU16, readU32, readI16, readF32 } from './mip.mjs'

export const TDF_GRID_LINE = 32
export const TDF_GRID_INFO_SIZE = 288

export function parseTdf(buffer) {
  if (buffer.toString('latin1', 0, 4) !== 'TDF1') throw new Error('Not a TDF1 file')
  const numTexLayers = readU32(buffer, 4)
  const width = readU32(buffer, 8)
  const depth = readU32(buffer, 12)
  const filterScale = readF32(buffer, 16)
  const numAllocatedMipXs = readU32(buffer, 20)
  const numMipLevels = readU32(buffer, 24)
  const numAllocatedMipEdges = readU32(buffer, 28)
  const numGrids = TDF_GRID_LINE * TDF_GRID_LINE
  const stepX = Math.floor(width / TDF_GRID_LINE)
  const stepY = Math.floor(depth / TDF_GRID_LINE)

  const lods = []
  let offset = 32
  let mw = stepX + 1
  let mh = stepY + 1
  for (let i = 0; i < numAllocatedMipXs; i++) {
    if (i > 0) {
      mw = Math.floor((mw - 1) / 2) + 1
      mh = Math.floor((mh - 1) / 2) + 1
    }
    const count = mw * mh * numGrids
    lods.push({ width: mw, height: mh, offset, bytes: count * 8 })
    offset += count * 8
  }

  const edges = []
  mw = stepX + 1
  mh = stepY + 1
  for (let i = 0; i < numMipLevels - 1 && i < 4; i++) {
    const count = (mw + mh) * 2 * numGrids
    edges.push({ width: mw, height: mh, offset, bytes: count * 2 })
    offset += count * 2
    mw = Math.floor((mw - 1) / 2) + 1
    mh = Math.floor((mh - 1) / 2) + 1
  }

  const gridInfoOffset = offset
  offset += numGrids * TDF_GRID_INFO_SIZE
  const unknownA = { offset, bytes: 0x1000 }
  offset += 0x1000
  const unknownB = { offset, bytes: buffer.length - offset }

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
    unknownA,
    unknownB,
  }
}

export function readTdfHeights(buffer, tdf = parseTdf(buffer)) {
  const { width, depth, filterScale, gridInfoOffset, lods } = tdf
  const lod = lods[0]
  const heights = new Float32Array(width * depth)
  const normals = new Int8Array(width * depth * 3)
  const weights = new Uint16Array(width * depth)
  const flags = new Uint8Array(width * depth)
  let min = Infinity
  let max = -Infinity

  for (let gy = 0; gy < TDF_GRID_LINE; gy++) {
    for (let gx = 0; gx < TDF_GRID_LINE; gx++) {
      const grid = gx * TDF_GRID_LINE + gy
      const gi = gridInfoOffset + grid * TDF_GRID_INFO_SIZE
      const startX = readI16(buffer, gi + 12)
      const startY = readI16(buffer, gi + 14)
      const base = lod.offset + grid * lod.width * lod.height * 8
      for (let py = 0; py < lod.height; py++) {
        for (let px = 0; px < lod.width; px++) {
          const p = base + (py * lod.width + px) * 8
          const x = startX + px
          const y = startY + py
          if (x < 0 || y < 0 || x >= width || y >= depth) continue
          const index = y * width + x
          const h = readU16(buffer, p) * filterScale
          heights[index] = h
          normals[index * 3] = buffer.readInt8(p + 2)
          normals[index * 3 + 1] = buffer.readInt8(p + 3)
          normals[index * 3 + 2] = buffer.readInt8(p + 4)
          flags[index] = buffer[p + 5]
          weights[index] = readU16(buffer, p + 6)
          if (h < min) min = h
          if (h > max) max = h
        }
      }
    }
  }
  return { heights, normals, weights, flags, width, depth, min, max, ...tdf }
}

export function sampleTdfHeight(terrain, gx, gz) {
  const { heights, width, depth } = terrain
  const x0 = Math.floor(gx)
  const z0 = Math.floor(gz)
  if (x0 < 0 || z0 < 0 || x0 >= width - 1 || z0 >= depth - 1) return null
  const fx = gx - x0
  const fz = gz - z0
  const i = z0 * width + x0
  return (
    heights[i] * (1 - fx) * (1 - fz) +
    heights[i + 1] * fx * (1 - fz) +
    heights[i + width] * (1 - fx) * fz +
    heights[i + width + 1] * fx * fz
  )
}

/** The 4 texture layers assigned to each 32x32 grid, when present. */
export function readTdfLayerSets(buffer, tdf = parseTdf(buffer)) {
  const sets = []
  for (let grid = 0; grid < tdf.numGrids; grid++) {
    const gi = tdf.gridInfoOffset + grid * TDF_GRID_INFO_SIZE
    sets.push([buffer[gi + 284], buffer[gi + 285], buffer[gi + 286], buffer[gi + 287]])
  }
  return sets
}

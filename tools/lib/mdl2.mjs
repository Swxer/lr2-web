import { readU16, readU32, readF32, readAscii } from './mip.mjs'

/**
 * LEGO Racers 2 MDL2 model parser.
 *
 * The community-documented GEO1 layout has a 100-byte render-group header on
 * disk (the last 8 bytes are a pair of runtime pointers in the PC data), then
 * the vertex block, then the fill/index block. Positions are stored in raw
 * (x, y, z) order — do not swizzle them.
 */

export function parseMdl2(buffer) {
  const magic = buffer.toString('latin1', 0, 4)
  if (magic !== 'MDL2' && magic !== 'MDL1') {
    throw new Error(`Unsupported model magic ${JSON.stringify(magic)}`)
  }
  const headerSize = readU32(buffer, 4)
  const inertia = [readF32(buffer, 8), readF32(buffer, 12), readF32(buffer, 16)]
  let o = 20
  const boundingRadius = readF32(buffer, o)
  const distanceFadeFlags = readU32(buffer, o + 4)
  const hasBoundingBox = readU32(buffer, o + 8)
  o += 12

  let boundingBox = null
  if (hasBoundingBox) {
    boundingBox = {
      min: [readF32(buffer, o), readF32(buffer, o + 4), readF32(buffer, o + 8)],
      max: [readF32(buffer, o + 12), readF32(buffer, o + 16), readF32(buffer, o + 20)],
      center: [readF32(buffer, o + 24), readF32(buffer, o + 28), readF32(buffer, o + 32)],
      rotationY: readF32(buffer, o + 36),
    }
    o += 40
  }

  const useUniqueMaterials = readU32(buffer, o)
  const useUniqueTextures = readU32(buffer, o + 4)
  const useGenericGeometry = readU32(buffer, o + 8)
  const vertexBufferFlags = readU32(buffer, o + 12)
  o += 16 + 48

  const bitmapCount = readU32(buffer, o)
  o += 4
  const bitmaps = []
  for (let i = 0; i < bitmapCount; i++) {
    bitmaps.push({
      path: readAscii(buffer, o, 256),
      type: readU32(buffer, o + 256),
      index: readU32(buffer, o + 260),
    })
    o += 264
  }

  const materialCount = readU32(buffer, o)
  o += 4
  const materials = []
  if (magic === 'MDL2') {
    for (let i = 0; i < materialCount; i++) {
      materials.push({
        ambient: [readF32(buffer, o), readF32(buffer, o + 4), readF32(buffer, o + 8), readF32(buffer, o + 12)],
        diffuse: [readF32(buffer, o + 16), readF32(buffer, o + 20), readF32(buffer, o + 24), readF32(buffer, o + 28)],
        specular: [readF32(buffer, o + 32), readF32(buffer, o + 36), readF32(buffer, o + 40), readF32(buffer, o + 44)],
        emissive: [readF32(buffer, o + 48), readF32(buffer, o + 52), readF32(buffer, o + 56), readF32(buffer, o + 60)],
        shine: readF32(buffer, o + 64),
        alpha: readF32(buffer, o + 68),
        alphaType: readU32(buffer, o + 72),
        flags: readU32(buffer, o + 76),
        animName: readAscii(buffer, o + 80, 8),
      })
      o += 88
    }
  } else {
    o += materialCount * 28
  }

  let co = 8 + headerSize
  const chunks = []
  while (co + 8 <= buffer.length) {
    const name = buffer.toString('latin1', co, co + 4)
    if (name === '\0\0\0\0' || !name.trim()) break
    const size = readU32(buffer, co + 4)
    if (co + 8 + size > buffer.length) break
    chunks.push({ name, offset: co, size })
    co += 8 + size
  }

  return {
    magic,
    headerSize,
    inertia,
    boundingRadius,
    distanceFadeFlags,
    hasBoundingBox,
    boundingBox,
    useUniqueMaterials,
    useUniqueTextures,
    useGenericGeometry,
    vertexBufferFlags,
    bitmaps,
    materials,
    chunks,
  }
}

const GROUP_HEADER_SIZE = 100
const DETAIL_HEADER_SIZE = 20

/**
 * Parse the GEO1 chunk into detail levels and render groups.
 * Only LOD0 is needed by the renderer, but every level is parsed so callers
 * can inspect the model or choose a different LOD later.
 */
export function parseGeo1(buffer, chunk, { lod = 0 } = {}) {
  let o = chunk.offset + 8
  const detailLevelCount = readU32(buffer, o)
  o += 4
  const levels = []

  for (let dl = 0; dl < detailLevelCount; dl++) {
    const level = {
      type: readU32(buffer, o),
      maxEdgeLength: readF32(buffer, o + 4),
      renderGroups: [],
    }
    const groupCount = readU32(buffer, o + 8)
    o += DETAIL_HEADER_SIZE

    for (let rg = 0; rg < groupCount; rg++) {
      const start = o
      const polygons = readU16(buffer, o)
      const material = readU16(buffer, o + 4)
      const effects = readU16(buffer, o + 6)
      const texture = readU16(buffer, o + 32)
      const vertexOffsetPosition = readU32(buffer, o + 60)
      const vertexOffsetNormal = readU32(buffer, o + 64)
      const vertexOffsetColour = readU32(buffer, o + 68)
      const vertexOffsetTexcoord = readU32(buffer, o + 72)
      const vertexSize = readU32(buffer, o + 76)
      const texcoordSets = readU32(buffer, o + 80)
      const vertexFlags = readU16(buffer, o + 84)
      const vertexCount = readU16(buffer, o + 86)

      const vertexStart = start + GROUP_HEADER_SIZE
      const vertexBytes = vertexCount * vertexSize
      if (
        vertexSize < 12 ||
        vertexCount === 0 ||
        vertexStart + vertexBytes > buffer.length ||
        vertexStart + vertexBytes < vertexStart
      ) {
        throw new Error(`Invalid GEO1 vertex block at group ${rg}`)
      }

      const positions = new Float32Array(vertexCount * 3)
      const normals = new Float32Array(vertexCount * 3)
      const uvs = new Float32Array(vertexCount * 2)
      const colours = vertexOffsetColour !== 0x80000000 ? new Float32Array(vertexCount * 4) : null

      for (let v = 0; v < vertexCount; v++) {
        const p = vertexStart + v * vertexSize
        positions[v * 3] = readF32(buffer, p + vertexOffsetPosition)
        positions[v * 3 + 1] = readF32(buffer, p + vertexOffsetPosition + 4)
        positions[v * 3 + 2] = readF32(buffer, p + vertexOffsetPosition + 8)
        if (vertexOffsetNormal + 12 <= vertexSize) {
          normals[v * 3] = readF32(buffer, p + vertexOffsetNormal)
          normals[v * 3 + 1] = readF32(buffer, p + vertexOffsetNormal + 4)
          normals[v * 3 + 2] = readF32(buffer, p + vertexOffsetNormal + 8)
        }
        if (vertexOffsetTexcoord + 8 <= vertexSize) {
          uvs[v * 2] = readF32(buffer, p + vertexOffsetTexcoord)
          uvs[v * 2 + 1] = readF32(buffer, p + vertexOffsetTexcoord + 4)
        }
        if (colours) {
          colours[v * 4] = buffer[p + vertexOffsetColour] / 255
          colours[v * 4 + 1] = buffer[p + vertexOffsetColour + 1] / 255
          colours[v * 4 + 2] = buffer[p + vertexOffsetColour + 2] / 255
          colours[v * 4 + 3] = buffer[p + vertexOffsetColour + 3] / 255
        }
      }

      o = vertexStart + vertexBytes
      const fillType = readU32(buffer, o + 4)
      const fillCount = readU32(buffer, o + 8)
      o += 12

      const indices = []
      if (fillType === 0) {
        for (let f = 0; f < polygons; f++) {
          indices.push(readU16(buffer, o), readU16(buffer, o + 2), readU16(buffer, o + 4))
          o += 6
        }
      } else if (fillType === 1) {
        let a = readU16(buffer, o)
        let b = readU16(buffer, o + 2)
        o += 4
        for (let f = 0; f < polygons; f++) {
          const c = readU16(buffer, o)
          o += 2
          indices.push(a, b, c)
          a = b
          b = c
        }
      } else if (fillType === 2) {
        // Triangle fan: a centre vertex followed by the rim.
        const first = readU16(buffer, o)
        o += 4
        let prev = readU16(buffer, o)
        o += 2
        for (let f = 0; f < polygons; f++) {
          const next = readU16(buffer, o)
          o += 2
          indices.push(first, prev, next)
          prev = next
        }
      } else if (fillType === 3) {
        // Indexed list: explicit indices, no expansion.
        for (let f = 0; f < fillCount; f++) {
          indices.push(readU16(buffer, o))
          o += 2
        }
      } else {
        throw new Error(`Unsupported GEO1 fill type ${fillType} in group ${rg}`)
      }

      level.renderGroups.push({
        polygons,
        material,
        effects,
        texture,
        vertexFlags,
        vertexCount,
        vertexSize,
        texcoordSets,
        fillType,
        fillCount,
        positions,
        normals,
        uvs,
        colours,
        indices: Uint32Array.from(indices),
      })
    }

    levels.push(level)
  }

  if (lod >= 0 && lod < levels.length) {
    return levels[lod]
  }
  return levels[0] ?? null
}

/** Decode LOD0 of a model from a path + buffer. */
export function loadModel(buffer) {
  const model = parseMdl2(buffer)
  const geo = model.chunks.find((chunk) => chunk.name === 'GEO1')
  if (!geo) return { ...model, groups: [] }
  const level = parseGeo1(buffer, geo, { lod: 0 })
  return { ...model, level, groups: level?.renderGroups ?? [] }
}

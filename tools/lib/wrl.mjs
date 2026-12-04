import { readU32, readI16, readF32, readAscii } from './mip.mjs'

export function parseWrl(buffer) {
  if (buffer.toString('latin1', 0, 4) !== 'RC2W') {
    throw new Error('Not a WRL world file')
  }
  const version = readU32(buffer, 4)
  const records = []
  let o = 8
  while (o + 36 <= buffer.length) {
    if (buffer.toString('latin1', o, o + 4) !== 'OBMG') {
      const next = buffer.indexOf('OBMG', o + 1, 'latin1')
      if (next < 0) break
      o = next
      continue
    }
    const cls = readAscii(buffer, o + 4, 24)
    const flags = readU32(buffer, o + 28)
    const dataSize = readU32(buffer, o + 32)
    const bodyId = readU32(buffer, o + 36)
    const name = readAscii(buffer, o + 40, 32)
    const end = o + 36 + dataSize
    if (dataSize < 36 || end > buffer.length) {
      o += 4
      continue
    }
    records.push({
      offset: o,
      cls,
      flags,
      dataSize,
      bodyId,
      name,
      payloadOffset: o + 72,
      payloadLength: dataSize - 36,
      end,
    })
    o = end
  }
  return { version, records, buffer }
}

export function recordVec(buffer, record, offset) {
  const at = record.payloadOffset + offset
  return [readF32(buffer, at), readF32(buffer, at + 4), readF32(buffer, at + 8)]
}

export function recordString(buffer, record, offset, length) {
  return readAscii(buffer, record.payloadOffset + offset, length)
}

export function recordU32(buffer, record, offset) {
  return readU32(buffer, record.payloadOffset + offset)
}

export function recordF32(buffer, record, offset) {
  return readF32(buffer, record.payloadOffset + offset)
}

export function recordsOf(world, cls) {
  return world.records.filter((record) => record.cls === cls)
}

/** Group checkpoints sequentially using the four supervisor counts. */
export function readCheckpointGroups(world) {
  const buffer = world.buffer
  const supervisors = recordsOf(world, 'cCheckPointSupervisor').map((record) => {
    const match = /Track\s+(\d+)/i.exec(record.name)
    return {
      track: match ? Number(match[1]) : null,
      first: recordU32(buffer, record, 16),
      count: recordU32(buffer, record, 20),
    }
  })
  const checkpoints = recordsOf(world, 'cCheckPoint').map((record) => ({
    name: record.name,
    position: recordVec(buffer, record, 16),
    normal: recordVec(buffer, record, 32),
    model: recordString(buffer, record, 56, 128),
    record,
  }))
  const byTrack = new Map()
  let cursor = 0
  for (const supervisor of supervisors) {
    const slice = checkpoints.slice(cursor, cursor + supervisor.count)
    cursor += supervisor.count
    if (supervisor.track != null) byTrack.set(supervisor.track, slice)
  }
  return byTrack
}

/** Read cRaceStartPos entries, grouped by "Track N Pos M". */
export function readStartPositions(world) {
  const buffer = world.buffer
  const result = new Map()
  for (const record of recordsOf(world, 'cRaceStartPos')) {
    const match = /Track\s+(\d+)\s+Pos\s+(\d+)/i.exec(record.name)
    if (!match) continue
    const track = Number(match[1])
    const index = Number(match[2])
    if (!result.has(track)) result.set(track, [])
    result.get(track).push({
      index,
      position: recordVec(buffer, record, 16),
      forward: recordVec(buffer, record, 32),
      name: record.name,
    })
  }
  for (const list of result.values()) list.sort((a, b) => a.index - b.index)
  return result
}

/**
 * Read AI section sets. Each supervisor owns a complete section graph whose
 * `end` link points at the next section. Following it produces the driveable
 * centreline for that track.
 */
export function readAiPaths(world) {
  const buffer = world.buffer
  const groups = new Map()
  for (const record of recordsOf(world, 'cAISection')) {
    const supervisor = readAscii(buffer, record.payloadOffset, 16).replace(/\0.*$/, '').trim()
    if (!groups.has(supervisor)) groups.set(supervisor, new Map())
    const start = recordU32(buffer, record, 16)
    const end = recordU32(buffer, record, 20)
    const length = recordF32(buffer, record, 88)
    const nodes = []
    for (let i = 0; i < 8; i++) {
      const at = record.payloadOffset + 92 + i * 36
      nodes.push({
        position: [
          readF32(buffer, at),
          readF32(buffer, at + 4),
          readF32(buffer, at + 8),
        ],
        normal: [
          readF32(buffer, at + 12),
          readF32(buffer, at + 16),
          readF32(buffer, at + 20),
        ],
        left: readF32(buffer, at + 24),
        right: readF32(buffer, at + 28),
        tag: readU32(buffer, at + 32),
      })
    }
    groups.get(supervisor).set(start, { start, end, length, nodes })
  }

  const paths = new Map()
  for (const [supervisor, sections] of groups) {
    const match = /Track\s+(\d+)/i.exec(supervisor)
    if (!match) continue
    const track = Number(match[1])
    let id = Math.min(...sections.keys())
    const seen = new Set()
    const points = []
    const widths = []
    while (!seen.has(id)) {
      const section = sections.get(id)
      if (!section) break
      seen.add(id)
      for (const node of section.nodes) {
        points.push(node.position)
        widths.push({ left: node.left, right: node.right })
      }
      id = section.end
    }
    paths.set(track, { supervisor, points, widths, sections: seen.size })
  }
  return paths
}

/** Convenience: static / mobile object placements. */
export function readPlacements(world) {
  const buffer = world.buffer
  const statics = []
  for (const record of recordsOf(world, 'cGeneralStatic')) {
    const model = recordString(buffer, record, 56, 128)
    if (!model) continue
    statics.push({
      name: record.name,
      model,
      position: recordVec(buffer, record, 16),
      forward: recordVec(buffer, record, 32),
      scale: [recordF32(buffer, record, 44), recordF32(buffer, record, 48)],
      layer: recordU32(buffer, record, 52),
    })
  }
  const mobiles = []
  for (const record of recordsOf(world, 'cGeneralMobile')) {
    const model = recordString(buffer, record, 72, 128)
    if (!model) continue
    mobiles.push({
      name: record.name,
      model,
      position: recordVec(buffer, record, 16),
      forward: recordVec(buffer, record, 32),
      record,
    })
  }
  return { statics, mobiles }
}

export function readTerrainRecord(world) {
  const record = recordsOf(world, 'cLegoTerrain')[0]
  if (!record) return null
  const buffer = world.buffer
  return {
    position: recordVec(buffer, record, 16),
    orientation: recordVec(buffer, record, 32),
    directory: recordString(buffer, record, 56, 128),
    scaleX: recordF32(buffer, record, 184),
    heightScale: recordF32(buffer, record, 188),
    scaleZ: recordF32(buffer, record, 192),
    gridX: recordU32(buffer, record, 196),
    gridZ: recordU32(buffer, record, 200),
    layerIds: Array.from({ length: 11 }, (_, i) => recordU32(buffer, record, 256 + i * 4)),
  }
}

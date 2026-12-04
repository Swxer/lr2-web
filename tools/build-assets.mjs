#!/usr/bin/env node
/*
 * build-assets.mjs
 *
 * Turns the extracted LEGO Racers 2 data into browser-ready runtime assets.
 *
 * Original game files are never committed. This script reads
 * game-data/extracted (created by tools/extract-gtc.mjs) and writes:
 *
 *   public/game/manifest.json   catalog of extracted files
 *   public/game/world.json      track paths, checkpoints, spawns, cars
 *   public/game/terrain.bin     heightfield (Float32, 513 x 513)
 *   public/game/terrain.png     baked terrain albedo (2048 x 2048)
 *   public/game/minimap.png     stylised island map (512 x 512)
 *   public/game/models.bin      model + merged-scenery vertex buffers
 *   public/game/models.json     index for models.bin + texture table
 *   public/game/textures/*.png  decoded model textures
 *
 * Usage:
 *   node tools/build-assets.mjs [--verify]
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, extname, join, relative, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'

import { encodePng } from './lib/png.mjs'
import {
  buildFileIndex,
  decodeMip,
  resolveTexturePath,
} from './lib/mip.mjs'
import { readTdfHeights } from './lib/tdf.mjs'
import { loadModel } from './lib/mdl2.mjs'
import {
  parseWrl,
  readAiPaths,
  readCheckpointGroups,
  readStartPositions,
  recordsOf,
  recordString,
  recordVec,
} from './lib/wrl.mjs'

const root = resolve(import.meta.dirname, '..')
const extractedDir = join(root, 'game-data', 'extracted')
const dataDir = join(extractedDir, 'GAME DATA')
const publicDir = join(root, 'public', 'game')
const verify = process.argv.includes('--verify')

const WORLD_FILE = join(dataDir, 'SAVED WORLDS', 'SANDY.WRL')
const TERRAIN_DIR = join(dataDir, 'EDITOR GEN', 'TERRAIN', 'SANDY ISLAND')
const TDF_FILE = join(TERRAIN_DIR, 'TERRDATA.TDF')
const MACRO_FILE = join(TERRAIN_DIR, 'TERRAINMIPPED.MIP')

const TRACK_NAMES = {
  1: 'Cove Circuit',
  2: 'Beach Sprint',
  3: 'Dune Pass',
  4: 'Island Grand Prix',
}

const TERRAIN_SCALE = 0.85
const TERRAIN_OFFSET_Y = -108.3683853
const SEA_LEVEL = 14
const LAPS = 2

function walk(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    const stat = statSync(full)
    if (stat.isDirectory()) out.push(...walk(full))
    else out.push(full)
  }
  return out
}

function ensureDir(file) {
  mkdirSync(dirname(file), { recursive: true })
}

function smoothstep(edge0, edge1, x) {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

function mix(a, b, t) {
  return a + (b - a) * t
}

function hash2(x, y) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295
}

function noise2(x, y) {
  const xi = Math.floor(x)
  const yi = Math.floor(y)
  const xf = x - xi
  const yf = y - yi
  const u = xf * xf * (3 - 2 * xf)
  const v = yf * yf * (3 - 2 * yf)
  const a = hash2(xi, yi)
  const b = hash2(xi + 1, yi)
  const c = hash2(xi, yi + 1)
  const d = hash2(xi + 1, yi + 1)
  return mix(mix(a, b, u), mix(c, d, u), v)
}

function slugifyPath(rel) {
  return rel
    .replaceAll('\\', '/')
    .replace(/^game data\//i, '')
    .replace(/\.md2$/i, '')
    .replace(/[^a-z0-9/_-]+/gi, '_')
    .toLowerCase()
}

function normalizeModelPath(rel) {
  return rel.replace(/^game data[\\/]/i, '').replaceAll('\\', '/')
}

function samplePacked(image, u, v) {
  const w = image.width
  const h = image.height
  let fx = u * w
  let fy = v * h
  fx -= Math.floor(fx / w) * w
  fy -= Math.floor(fy / h) * h
  const x0 = fx | 0
  const y0 = fy | 0
  const x1 = x0 + 1 === w ? 0 : x0 + 1
  const y1 = y0 + 1 === h ? 0 : y0 + 1
  const tx = fx - x0
  const ty = fy - y0
  const rgba = image.rgba
  const i00 = (y0 * w + x0) * 4
  const i10 = (y0 * w + x1) * 4
  const i01 = (y1 * w + x0) * 4
  const i11 = (y1 * w + x1) * 4
  const r = mix(mix(rgba[i00], rgba[i10], tx), mix(rgba[i01], rgba[i11], tx), ty)
  const g = mix(mix(rgba[i00 + 1], rgba[i10 + 1], tx), mix(rgba[i01 + 1], rgba[i11 + 1], tx), ty)
  const b = mix(mix(rgba[i00 + 2], rgba[i10 + 2], tx), mix(rgba[i01 + 2], rgba[i11 + 2], tx), ty)
  return (r << 16) | (g << 8) | b
}

function mixPacked(a, b, t) {
  const r = mix((a >> 16) & 255, (b >> 16) & 255, t)
  const g = mix((a >> 8) & 255, (b >> 8) & 255, t)
  const bl = mix(a & 255, b & 255, t)
  return (r << 16) | (g << 8) | bl
}

if (!existsSync(join(extractedDir, '.GTC'))) {
  if (verify) {
    console.error('ERROR: no extracted data. Run `npm run assets` first.')
    process.exit(1)
  }
  console.log('Extracted data not found, running extractor...')
  execFileSync(process.execPath, [join(root, 'tools', 'extract-gtc.mjs')], {
    stdio: 'inherit',
  })
}

/* ------------------------------------------------------------------ */
/* File catalog / manifest                                            */
/* ------------------------------------------------------------------ */

const allFiles = walk(extractedDir).filter((p) => !p.endsWith('.GTC'))
const fileIndex = buildFileIndex(allFiles)
const pathIndex = new Map()
for (const full of allFiles) {
  const rel = relative(extractedDir, full).replaceAll('\\', '/').toLowerCase()
  pathIndex.set(rel, full)
}

const manifestFiles = allFiles.map((full) => {
  const rel = relative(extractedDir, full).replaceAll('\\', '/')
  return { path: rel, size: statSync(full).size, ext: extname(rel).toUpperCase() }
})

const byExt = {}
let totalBytes = 0
for (const file of manifestFiles) {
  totalBytes += file.size
  byExt[file.ext] = (byExt[file.ext] ?? 0) + 1
}
const sortedByExt = Object.fromEntries(Object.entries(byExt).sort((a, b) => b[1] - a[1]))
const manifest = {
  generatedAt: new Date().toISOString(),
  source: 'GAMEDATA.GTC',
  fileCount: manifestFiles.length,
  totalBytes,
  byExt: sortedByExt,
  files: manifestFiles.sort((a, b) => a.path.localeCompare(b.path)),
}

if (verify) {
  console.log(`Files: ${manifest.fileCount}`)
  console.log(`Size:  ${(manifest.totalBytes / 1024 / 1024).toFixed(2)} MiB`)
  console.log('Types:')
  for (const [ext, count] of Object.entries(sortedByExt)) console.log(`  ${ext || '(none)'}: ${count}`)
  const expected = [
    'world.json',
    'models.json',
    'models.bin',
    'terrain.bin',
    'terrain.png',
    'minimap.png',
  ].map((name) => join(publicDir, name))
  const missing = expected.filter((file) => !existsSync(file))
  if (missing.length > 0) {
    console.error('\nERROR: runtime assets missing. Run `npm run assets`.')
    for (const file of missing) console.error('  ' + relative(root, file))
    process.exit(1)
  }
  console.log('\nRuntime assets present.')
  process.exit(0)
}

console.log(`Reading: ${extractedDir}`)
mkdirSync(publicDir, { recursive: true })

const fetchModel = (embeddedPath) => {
  const normalized = normalizeModelPath(embeddedPath)
  const key = ('game data/' + normalized).toLowerCase()
  const direct = pathIndex.get(key)
  if (direct) return direct
  // Some records use an upper-case "GAME DATA" prefix or mixed case folders.
  for (const [rel, full] of pathIndex) {
    if (rel.endsWith(normalized.toLowerCase())) return full
  }
  return null
}

const textures = new Map() // key -> { file, png }
const defaultTextureKey = '__default__'
const defaultTexture = {
  key: defaultTextureKey,
  file: null,
  png: null,
}

function textureFor(embeddedPath) {
  const resolved = resolveTexturePath(fileIndex, embeddedPath)
  if (!resolved) return defaultTexture
  const rel = relative(extractedDir, resolved).replaceAll('\\', '/')
  const key = rel.replace(/^game data\//i, '').replace(/\.mip$/i, '').toLowerCase()
  if (!textures.has(key)) {
    let image
    try {
      image = decodeMip(readFileSync(resolved))
    } catch (error) {
      console.warn(`  undecodable texture ${rel}: ${error.message}`)
      image = { width: 8, height: 8, rgba: Buffer.alloc(8 * 8 * 4).fill(200) }
    }
    textures.set(key, { key, file: resolved, image })
  }
  return textures.get(key)
}

/* ------------------------------------------------------------------ */
/* World / tracks                                                     */
/* ------------------------------------------------------------------ */

console.log('Parsing world...')
const world = parseWrl(readFileSync(WORLD_FILE))
const worldBuffer = world.buffer

const aiPaths = readAiPaths(world)
const checkpointGroups = readCheckpointGroups(world)
const startsByTrack = readStartPositions(world)

const trackIds = [...aiPaths.keys()].sort((a, b) => a - b)
const tracks = trackIds.map((id) => {
  const path = aiPaths.get(id)
  const starts = startsByTrack.get(id) ?? []
  const cps = checkpointGroups.get(id) ?? []
  let total = 0
  for (let i = 1; i < path.points.length; i++) {
    const a = path.points[i - 1]
    const b = path.points[i]
    total += Math.hypot(b[0] - a[0], b[2] - a[2])
  }
  const checkpoints = cps.map((cp) => {
    const [x, y, z] = cp.position
    const [nx, , nz] = cp.normal
    return {
      x: Math.round(x * 100) / 100,
      y: Math.round(y * 100) / 100,
      z: Math.round(z * 100) / 100,
      yaw: Math.round(Math.atan2(nx, nz) * 10000) / 10000,
      model: cp.model.split(/[\\/]/).pop() ?? '',
    }
  })
  return {
    id,
    name: TRACK_NAMES[id] ?? `Track ${id}`,
    laps: LAPS,
    length: Math.round(total),
    gateCount: Math.max(6, cps.length),
    checkpoints,
    path: path.points.map((point, i) => [
      Math.round(point[0] * 100) / 100,
      Math.round(point[1] * 100) / 100,
      Math.round(point[2] * 100) / 100,
      Math.round(path.widths[i].left * 100) / 100,
      Math.round(path.widths[i].right * 100) / 100,
    ]),
    starts: starts.map((start) => [
      Math.round(start.position[0] * 100) / 100,
      Math.round(start.position[1] * 100) / 100,
      Math.round(start.position[2] * 100) / 100,
      start.forward[0],
      start.forward[2],
    ]),
  }
})

console.log(
  'Tracks:',
  tracks.map((track) => `${track.id}:${track.name} ${track.path.length}pts ${track.length}u`).join(' | '),
)

/* ------------------------------------------------------------------ */
/* Checkpoint gates                                                   */
/* ------------------------------------------------------------------ */

const checkpointGateModelPath =
  'game data\\Common\\models\\checkpoints\\CP_medium.MD2'

/* ------------------------------------------------------------------ */
/* Terrain                                                            */
/* ------------------------------------------------------------------ */

console.log('Loading terrain...')
const tdf = readTdfHeights(readFileSync(TDF_FILE))
const terrainWidth = tdf.width
const terrainDepth = tdf.depth
const terrainWorldSize = (terrainWidth - 1) * 2
const terrainWorldMin = -terrainWorldSize / 2
const heights = new Float32Array(terrainWidth * terrainDepth)
for (let i = 0; i < heights.length; i++) {
  heights[i] = tdf.heights[i] * TERRAIN_SCALE + TERRAIN_OFFSET_Y
}

function heightAtGrid(gx, gz) {
  const x = Math.min(terrainWidth - 1, Math.max(0, gx))
  const z = Math.min(terrainDepth - 1, Math.max(0, gz))
  return heights[z * terrainWidth + x]
}

function heightAtWorld(wx, wz) {
  const gx = wx / 2 + (terrainWidth - 1) / 2
  const gz = wz / 2 + (terrainDepth - 1) / 2
  const x0 = Math.floor(gx)
  const z0 = Math.floor(gz)
  const fx = gx - x0
  const fz = gz - z0
  const h00 = heightAtGrid(x0, z0)
  const h10 = heightAtGrid(x0 + 1, z0)
  const h01 = heightAtGrid(x0, z0 + 1)
  const h11 = heightAtGrid(x0 + 1, z0 + 1)
  return mix(mix(h00, h10, fx), mix(h01, h11, fx), fz)
}

writeFileSync(join(publicDir, 'terrain.bin'), Buffer.from(heights.buffer))

console.log('Decoding terrain detail textures...')
const detail = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((n) =>
  decodeMip(readFileSync(join(TERRAIN_DIR, `TEXTURE${n}.MIP`))),
)
const macro = decodeMip(readFileSync(MACRO_FILE))

writeFileSync(join(publicDir, 'minimap.png'), encodePng(macro.width, macro.height, macro.rgba))

console.log('Baking terrain albedo (2048 x 2048)...')
const bakeSize = 2048
const albedo = Buffer.alloc(bakeSize * bakeSize * 4)
const tileScale = 12
const bakeStart = Date.now()

for (let py = 0; py < bakeSize; py++) {
  const wz = terrainWorldMin + ((py + 0.5) / bakeSize) * terrainWorldSize
  for (let px = 0; px < bakeSize; px++) {
    const wx = terrainWorldMin + ((px + 0.5) / bakeSize) * terrainWorldSize
    const h = heightAtWorld(wx, wz)
    const hx = heightAtWorld(wx + 2, wz) - h
    const hz = heightAtWorld(wx, wz + 2) - h
    const slope = Math.hypot(hx, hz) / 2

    const n1 = noise2(wx * 0.013, wz * 0.013)
    const n2 = noise2(wx * 0.07 + 31.7, wz * 0.07 - 12.3)
    const u = wx / tileScale
    const v = wz / tileScale

    // Base ground: lush grass -> dry grass -> sand near the shoreline.
    const lush = samplePacked(detail[0], u * 0.5, v * 0.5)
    const dry = samplePacked(detail[2], u * 0.6 + 0.3, v * 0.6)
    const flowers = samplePacked(detail[5], u * 0.45 + 0.1, v * 0.45 + 0.6)
    let ground = mixPacked(lush, dry, smoothstep(40, 105, h) * 0.65 + n1 * 0.35)
    ground = mixPacked(ground, flowers, smoothstep(0.62, 0.85, n2) * 0.45)

    const sand = samplePacked(detail[1], u * 0.4, v * 0.4)
    const dune = samplePacked(detail[4], u * 0.35 + 0.2, v * 0.35)
    const sandMix = mixPacked(sand, dune, smoothstep(0.35, 0.8, n2))
    const sandWeight = smoothstep(34, 16, h)
    ground = mixPacked(ground, sandMix, sandWeight)

    // Cliffs and steep hills use the rock set.
    const rockA = samplePacked(detail[9], u * 0.75, v * 0.75)
    const rockB = samplePacked(detail[6], u * 0.7 + 0.4, v * 0.7)
    const rockC = samplePacked(detail[3], u * 0.8 + 0.2, v * 0.8 + 0.3)
    const rockD = samplePacked(detail[8], u * 0.9 + 0.7, v * 0.9)
    let rock = mixPacked(rockA, rockB, n1)
    rock = mixPacked(rock, rockC, smoothstep(100, 190, h) * 0.5)
    rock = mixPacked(rock, rockD, smoothstep(0.55, 0.9, n2) * 0.35)
    const rockWeight = smoothstep(0.62, 1.0, slope)
    ground = mixPacked(ground, rock, rockWeight)

    // Large-scale colour from the original overview texture.
    const macroU = (wx - terrainWorldMin) / terrainWorldSize
    const macroV = (wz - terrainWorldMin) / terrainWorldSize
    const macroColor = samplePacked(macro, macroU, macroV)
    const macroWeight = 0.08 + 0.06 * (1 - rockWeight) * (1 - sandWeight)
    ground = mixPacked(ground, macroColor, macroWeight)

    // Gentle height shading to give the baked map some depth.
    const shade = 0.94 + 0.12 * smoothstep(0, 160, h) + (n1 - 0.5) * 0.06
    const i = (py * bakeSize + px) * 4
    albedo[i] = Math.min(255, Math.max(0, ((ground >> 16) & 255) * shade))
    albedo[i + 1] = Math.min(255, Math.max(0, ((ground >> 8) & 255) * shade))
    albedo[i + 2] = Math.min(255, Math.max(0, (ground & 255) * shade))
    albedo[i + 3] = 255
  }
  if (py % 256 === 0) {
    const pct = Math.round((py / bakeSize) * 100)
    process.stdout.write(`\r  ${pct}%`)
  }
}
process.stdout.write('\r  100%\n')
console.log(`  baked in ${((Date.now() - bakeStart) / 1000).toFixed(1)}s`)
writeFileSync(join(publicDir, 'terrain.png'), encodePng(bakeSize, bakeSize, albedo))

/* ------------------------------------------------------------------ */
/* Model bundle helpers                                               */
/* ------------------------------------------------------------------ */

const binChunks = []
let binLength = 0

function pad4() {
  const pad = (4 - (binLength % 4)) % 4
  if (pad > 0) {
    binChunks.push(Buffer.alloc(pad))
    binLength += pad
  }
}

function appendArray(array) {
  pad4()
  const buffer = Buffer.from(array.buffer, array.byteOffset, array.byteLength)
  const offset = binLength
  binChunks.push(buffer)
  binLength += buffer.length
  return { offset, count: array.length }
}

const modelRecords = new Map()
const modelCache = new Map()

function modelId(embeddedPath) {
  return slugifyPath(embeddedPath)
}

function buildGroups(embeddedPath) {
  const id = modelId(embeddedPath)
  if (modelCache.has(id)) return modelCache.get(id)
  const file = fetchModel(embeddedPath)
  if (!file) {
    console.warn('  missing model:', embeddedPath)
    modelCache.set(id, null)
    return null
  }
  let model
  try {
    model = loadModel(readFileSync(file))
  } catch (error) {
    console.warn('  failed model:', embeddedPath, error.message)
    modelCache.set(id, null)
    return null
  }
  if (!model.groups || model.groups.length === 0) {
    modelCache.set(id, null)
    return null
  }

  const groups = []
  for (const group of model.groups) {
    if (group.vertexCount === 0 || group.indices.length < 3) continue
    const texture = group.texture < model.bitmaps.length
      ? textureFor(model.bitmaps[group.texture].path)
      : defaultTexture
    const source = {
      positions: group.positions,
      normals: group.normals,
      uvs: group.uvs,
      indices: group.indices,
    }
    const record = {
      texture: texture.key,
      position: appendArray(group.positions),
      normal: appendArray(group.normals),
      uv: appendArray(group.uvs),
      indices: appendArray(group.indices),
      source,
    }
    if (group.colours) {
      record.colour = appendArray(group.colours)
      source.colours = group.colours
    }
    groups.push(record)
  }

  const built = { id, file: embeddedPath, groups }
  modelRecords.set(id, built)
  modelCache.set(id, built)
  return built
}

/* ------------------------------------------------------------------ */
/* Scenery: merge every placement into world-space texture groups     */
/* ------------------------------------------------------------------ */

console.log('Collecting scenery placements...')
const sceneryPlacements = []
const roadModelPath = 'game data\\Sandy Island\\Objects\\Models\\road new_all.MD2'

for (const record of recordsOf(world, 'cGeneralStatic')) {
  const model = recordString(worldBuffer, record, 56, 128)
  if (!model) continue
  sceneryPlacements.push({
    model,
    position: recordVec(worldBuffer, record, 16),
    forward: recordVec(worldBuffer, record, 32),
    kind: 'static',
  })
}

for (const record of recordsOf(world, 'cGeneralMobile')) {
  const model = recordString(worldBuffer, record, 72, 128)
  if (!model) continue
  const position = recordVec(worldBuffer, record, 16)
  const name = record.name
  const attach =
    Math.hypot(position[0], position[2]) < 2.5 ||
    /rotor|blade|prop|spinner|floater|camera|spline/i.test(model) ||
    /rotor|blade|prop|spinner|floater|camera|spline/i.test(name)
  if (attach) continue
  sceneryPlacements.push({
    model,
    position,
    forward: recordVec(worldBuffer, record, 32),
    kind: 'mobile',
  })
}

console.log(`Placements: ${sceneryPlacements.length}`)

const sceneryGroups = new Map() // texture key -> arrays
for (const placement of sceneryPlacements) {
  const built = buildGroups(placement.model)
  if (!built) continue
  const yaw = Math.atan2(placement.forward[0], placement.forward[2])
  const cos = Math.cos(yaw)
  const sin = Math.sin(yaw)
  const [tx, ty, tz] = placement.position

  for (const group of built.groups) {
    if (!sceneryGroups.has(group.texture)) {
      sceneryGroups.set(group.texture, {
        texture: group.texture,
        positions: [],
        normals: [],
        uvs: [],
        indices: [],
        vertexCount: 0,
      })
    }
    const target = sceneryGroups.get(group.texture)
    const srcPos = group.source.positions
    const srcNormal = group.source.normals
    const srcUv = group.source.uvs
    const srcIndex = group.source.indices
    const base = target.vertexCount
    for (let i = 0; i < srcPos.length; i += 3) {
      const x = srcPos[i]
      const y = srcPos[i + 1]
      const z = srcPos[i + 2]
      target.positions.push(x * cos + z * sin + tx, y + ty, -x * sin + z * cos + tz)
      const nx = srcNormal[i]
      const ny = srcNormal[i + 1]
      const nz = srcNormal[i + 2]
      target.normals.push(nx * cos + nz * sin, ny, -nx * sin + nz * cos)
      target.uvs.push(srcUv[(i / 3) * 2], srcUv[(i / 3) * 2 + 1])
    }
    for (let i = 0; i < srcIndex.length; i++) target.indices.push(srcIndex[i] + base)
    target.vertexCount += srcPos.length / 3
  }
}

const sceneryRecords = []
for (const group of sceneryGroups.values()) {
  if (group.vertexCount === 0) continue
  sceneryRecords.push({
    texture: group.texture,
    position: appendArray(Float32Array.from(group.positions)),
    normal: appendArray(Float32Array.from(group.normals)),
    uv: appendArray(Float32Array.from(group.uvs)),
    indices: appendArray(Uint32Array.from(group.indices)),
  })
}
console.log(`Scenery groups: ${sceneryRecords.length}`)

/* ------------------------------------------------------------------ */
/* Cars and props                                                     */
/* ------------------------------------------------------------------ */

const CAR_MODELS = [
  {
    id: 'player',
    chassis: 'game data\\Objects\\Bricks\\Sandy\\Chassis\\CHASSIS BEACH BUG.MD2',
    wheel: 'game data\\Objects\\Bricks\\Sandy\\WHEEL 1 YELLOW.MD2',
    wheelZ: 1.08,
    wheelX: 0.53,
    wheelRadius: 0.51,
    colour: '#f6c51c',
  },
  {
    id: 'ai-1',
    chassis: 'game data\\Objects\\Bricks\\Sandy\\Chassis\\CHASSIS CG4X4.MD2',
    wheel: 'game data\\Objects\\Bricks\\Sandy\\WHEEL 1 WHITE.MD2',
    wheelZ: 1.42,
    wheelX: 0.86,
    wheelRadius: 0.51,
    colour: '#e33a2e',
  },
  {
    id: 'ai-2',
    chassis: 'game data\\Objects\\Bricks\\Sandy\\Chassis\\CHASSIS DIGGER.MD2',
    wheel: 'game data\\Objects\\Bricks\\Sandy\\WHEEL 1 WHITE.MD2',
    wheelZ: 1.5,
    wheelX: 0.9,
    wheelRadius: 0.51,
    colour: '#4aa8ff',
  },
  {
    id: 'ai-3',
    chassis: 'game data\\Objects\\Bricks\\Sandy\\Chassis\\CHASSIS FIRETRUCK.MD2',
    wheel: 'game data\\Objects\\Bricks\\Sandy\\WHEEL 1 WHITE.MD2',
    wheelZ: 1.55,
    wheelX: 0.95,
    wheelRadius: 0.51,
    colour: '#3ddc97',
  },
]

for (const car of CAR_MODELS) {
  buildGroups(car.chassis)
  buildGroups(car.wheel)
}
buildGroups(checkpointGateModelPath)
buildGroups('game data\\Common\\models\\start lights\\start_lights.MD2')
buildGroups(roadModelPath)

// Vertical offset from each gate model's pivot to its base, so a gate can be
// dropped onto the terrain without guessing its height.
const gateHeights = {}
for (const list of checkpointGroups.values()) {
  for (const checkpoint of list) {
    const base = checkpoint.model.split(/[\\/]/).pop()
    if (!base || gateHeights[base] !== undefined) continue
    const built = buildGroups(checkpoint.model)
    if (!built) continue
    let minY = Infinity
    let maxY = -Infinity
    for (const group of built.groups) {
      const positions = group.source.positions
      for (let i = 1; i < positions.length; i += 3) {
        if (positions[i] < minY) minY = positions[i]
        if (positions[i] > maxY) maxY = positions[i]
      }
    }
    if (Number.isFinite(minY)) {
      gateHeights[base] = {
        bottom: Math.round(-minY * 1000) / 1000,
        top: Math.round(maxY * 1000) / 1000,
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* Write model bundle + textures                                      */
/* ------------------------------------------------------------------ */

const textureTable = {}
const textureDir = join(publicDir, 'textures')
rmSync(textureDir, { recursive: true, force: true })
mkdirSync(textureDir, { recursive: true })
for (const [key, texture] of textures) {
  const flat = key.replaceAll('/', '_').replaceAll(' ', '_')
  const file = join(textureDir, `${flat}.png`)
  writeFileSync(file, encodePng(texture.image.width, texture.image.height, texture.image.rgba))
  textureTable[key] = `textures/${flat}.png`
}
textureTable[defaultTextureKey] = 'textures/__default__.png'

// Simple 4x4 checker fallback for a group with no resolvable texture.
const fallback = Buffer.alloc(4 * 4 * 4)
for (let y = 0; y < 4; y++) {
  for (let x = 0; x < 4; x++) {
    const i = (y * 4 + x) * 4
    const value = (x + y) % 2 === 0 ? 210 : 160
    fallback[i] = value
    fallback[i + 1] = value
    fallback[i + 2] = value
    fallback[i + 3] = 255
  }
}
ensureDir(join(publicDir, 'textures', '__default__.png'))
writeFileSync(join(publicDir, 'textures', '__default__.png'), encodePng(4, 4, fallback))

const modelTable = {}
for (const [id, model] of modelRecords) {
  modelTable[id] = {
    file: model.file,
    groups: model.groups.map(({ texture, position, normal, uv, colour, indices }) => ({
      texture,
      position,
      normal,
      uv,
      colour,
      indices,
    })),
  }
}

writeFileSync(join(publicDir, 'models.bin'), Buffer.concat(binChunks))
writeFileSync(
  join(publicDir, 'models.json'),
  JSON.stringify({
    models: modelTable,
    scenery: sceneryRecords,
    textures: textureTable,
    defaultTexture: defaultTextureKey,
  }),
)

/* ------------------------------------------------------------------ */
/* World metadata                                                     */
/* ------------------------------------------------------------------ */

const carTable = CAR_MODELS.map((car) => ({
  id: car.id,
  chassis: modelId(car.chassis),
  wheel: modelId(car.wheel),
  wheelX: car.wheelX,
  wheelZ: car.wheelZ,
  wheelRadius: car.wheelRadius,
  colour: car.colour,
}))

const worldMeta = {
  generatedAt: new Date().toISOString(),
  terrain: {
    width: terrainWidth,
    depth: terrainDepth,
    worldSize: terrainWorldSize,
    worldMin: terrainWorldMin,
    heightScale: TERRAIN_SCALE,
    heightOffset: TERRAIN_OFFSET_Y,
    seaLevel: SEA_LEVEL,
    heights: 'terrain.bin',
    texture: 'terrain.png',
    minimap: 'minimap.png',
  },
  cars: carTable,
  gateModel: modelId(checkpointGateModelPath),
  gateHeights,
  startLightsModel: modelId('game data\\common\\models\\start lights\\start_lights.MD2'),
  tracks,
}

writeFileSync(join(publicDir, 'world.json'), JSON.stringify(worldMeta, null, 2))
writeFileSync(join(publicDir, 'manifest.json'), JSON.stringify(manifest, null, 2))

console.log('\nWrote runtime assets:')
for (const name of ['world.json', 'models.json', 'models.bin', 'terrain.bin', 'terrain.png', 'minimap.png', 'manifest.json']) {
  const file = join(publicDir, name)
  console.log(`  ${name.padEnd(16)} ${(statSync(file).size / 1024 / 1024).toFixed(2)} MiB`)
}
console.log(`  textures         ${textures.size + 1} PNG`)
console.log(`  models           ${modelRecords.size}`)
console.log(`  scenery groups   ${sceneryRecords.length}`)

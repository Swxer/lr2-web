import * as THREE from 'three'

/* ------------------------------------------------------------------ */
/* Runtime asset types                                                */
/* ------------------------------------------------------------------ */

interface BufferLocator {
  offset: number
  count: number
}

interface ModelGroup {
  texture: string
  position: BufferLocator
  normal: BufferLocator
  uv: BufferLocator
  colour?: BufferLocator
  indices: BufferLocator
}

interface ModelEntry {
  file: string
  groups: ModelGroup[]
}

interface ModelsJson {
  models: Record<string, ModelEntry>
  scenery: ModelGroup[]
  textures: Record<string, string>
  defaultTexture: string
}

interface CarDef {
  id: string
  chassis: string
  wheel: string
  wheelX: number
  wheelZ: number
  wheelRadius: number
  colour: string
}

interface TrackCheckpoint {
  x: number
  y: number
  z: number
  yaw: number
  model: string
}

interface TrackDef {
  id: number
  name: string
  laps: number
  length: number
  gateCount: number
  checkpoints: TrackCheckpoint[]
  path: number[][]
  starts: number[][]
}

interface WorldJson {
  terrain: {
    width: number
    depth: number
    worldSize: number
    worldMin: number
    heightScale: number
    heightOffset: number
    seaLevel: number
    heights: string
    texture: string
    minimap: string
  }
  cars: CarDef[]
  gateModel: string
  gateHeights: Record<string, { bottom: number; top: number }>
  startLightsModel: string
  tracks: TrackDef[]
}

/* ------------------------------------------------------------------ */
/* Public surface                                                     */
/* ------------------------------------------------------------------ */

export interface RaceHudState {
  phase: 'loading' | 'countdown' | 'racing' | 'finished'
  countdown: string
  speedKph: number
  lap: number
  laps: number
  position: number
  fieldSize: number
  time: number
  bestLap: number | null
  nextGate: number
  gates: number
  offRoad: boolean
}

export interface RaceResult {
  trackId: number
  trackName: string
  position: number
  fieldSize: number
  time: number
  bestLap: number
  laps: number
}

export interface RaceSceneOptions {
  canvas: HTMLCanvasElement
  hudRoot: HTMLElement
  trackId: number
  onState: (state: RaceHudState) => void
  onFinish: (result: RaceResult) => void
}

export interface RaceScene {
  dispose(): void
}

interface PathPoint {
  x: number
  y: number
  z: number
  left: number
  right: number
}

interface PathData {
  points: PathPoint[]
  cumulative: number[]
  length: number
  gates: { x: number; y: number; z: number; yaw: number; model: string }[]
}

interface NearestPath {
  s: number
  distance: number
  halfWidth: number
  index: number
}

interface AiRacer {
  def: CarDef
  root: THREE.Group
  tilt: THREE.Group
  wheels: THREE.Object3D[]
  frontWheels: THREE.Object3D[]
  wheelRadius: number
  travel: number
  speed: number
  baseSpeed: number
  lane: number
}

/* ------------------------------------------------------------------ */
/* Small helpers                                                      */
/* ------------------------------------------------------------------ */

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

function damp(current: number, target: number, rate: number, dt: number): number {
  return lerp(current, target, 1 - Math.exp(-rate * dt))
}

function formatOrdinal(value: number): string {
  const mod100 = value % 100
  if (mod100 >= 11 && mod100 <= 13) return `${value}th`
  if (value % 10 === 1) return `${value}st`
  if (value % 10 === 2) return `${value}nd`
  if (value % 10 === 3) return `${value}rd`
  return `${value}th`
}

/* ------------------------------------------------------------------ */
/* Race scene                                                         */
/* ------------------------------------------------------------------ */

export async function createRaceScene(options: RaceSceneOptions): Promise<RaceScene> {
  const { canvas, hudRoot, trackId, onState, onFinish } = options
  const base = `${import.meta.env.BASE_URL}game/`

  const [worldResponse, modelsResponse, modelsBuffer] = await Promise.all([
    fetch(base + 'world.json'),
    fetch(base + 'models.json'),
    fetch(base + 'models.bin').then((response) => response.arrayBuffer()),
  ])
  if (!worldResponse.ok || !modelsResponse.ok) {
    throw new Error('Could not load the Sandy Bay world assets.')
  }
  const world = (await worldResponse.json()) as WorldJson
  const models = (await modelsResponse.json()) as ModelsJson
  const terrainResponse = await fetch(base + world.terrain.heights)
  if (!terrainResponse.ok) throw new Error('Could not load the terrain heightfield.')
  const heights = new Float32Array(await terrainResponse.arrayBuffer())

  const foundTrack = world.tracks.find((item) => item.id === trackId)
  if (!foundTrack) throw new Error(`Track ${trackId} is not in the world.`)
  const track: TrackDef = foundTrack

  const pathData = buildPath(track)

  /* ---------------------------------------------------------------- */
  /* Renderer / scene                                                  */
  /* ---------------------------------------------------------------- */

  let renderer: THREE.WebGLRenderer
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    })
  } catch {
    throw new Error('WebGL is not available in this browser.')
  }
  renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, 1.75))
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.08

  const scene = new THREE.Scene()
  scene.background = new THREE.Color(0x9fd7f5)
  scene.fog = new THREE.Fog(0xc8e4f3, 320, 980)

  const camera = new THREE.PerspectiveCamera(62, 1, 0.5, 1600)
  camera.position.set(0, 150, 0)

  scene.add(new THREE.HemisphereLight(0xd8efff, 0x6f7b43, 1.25))
  const sun = new THREE.DirectionalLight(0xfff4d6, 2.35)
  sun.position.set(280, 420, 180)
  scene.add(sun)
  const rim = new THREE.DirectionalLight(0x78b8ff, 0.65)
  rim.position.set(-240, 180, -260)
  scene.add(rim)

  /* ---------------------------------------------------------------- */
  /* Texture loading                                                   */
  /* ---------------------------------------------------------------- */

  const loader = new THREE.TextureLoader()
  const textureCache = new Map<string, THREE.Texture>()
  const maxAnisotropy = renderer.capabilities.getMaxAnisotropy()

  function textureFor(key: string, options: { flipY?: boolean; repeat?: boolean; clamp?: boolean } = {}): THREE.Texture {
    const cacheKey = `${key}:${options.flipY === false ? 'f' : 'n'}:${options.repeat === false ? 'c' : 'r'}`
    const cached = textureCache.get(cacheKey)
    if (cached) return cached
    const file = models.textures[key] ?? models.textures[models.defaultTexture]
    const texture = loader.load(base + file)
    texture.colorSpace = THREE.SRGBColorSpace
    texture.anisotropy = Math.min(8, maxAnisotropy)
    texture.flipY = options.flipY !== false
    if (options.repeat === false) {
      texture.wrapS = THREE.ClampToEdgeWrapping
      texture.wrapT = THREE.ClampToEdgeWrapping
    } else {
      texture.wrapS = THREE.RepeatWrapping
      texture.wrapT = THREE.RepeatWrapping
    }
    textureCache.set(cacheKey, texture)
    return texture
  }

  function materialFor(
    key: string,
    kind: 'scenery' | 'car' | 'road',
    vertexColors = false,
  ): THREE.MeshStandardMaterial {
    const cacheKey = `${kind}:${key}:${vertexColors ? 'v' : 'p'}`
    const cached = materialCache.get(cacheKey)
    if (cached) return cached
    const map = textureFor(key, { repeat: true })
    const material = new THREE.MeshStandardMaterial({
      map,
      vertexColors,
      roughness: kind === 'car' ? 0.55 : 0.92,
      metalness: kind === 'car' ? 0.06 : 0.02,
      side: kind === 'car' ? THREE.FrontSide : THREE.DoubleSide,
      alphaTest: kind === 'scenery' ? 0.42 : 0,
    })
    if (kind === 'road') {
      material.polygonOffset = true
      material.polygonOffsetFactor = -1
      material.polygonOffsetUnits = -1
    }
    materialCache.set(cacheKey, material)
    return material
  }

  const materialCache = new Map<string, THREE.MeshStandardMaterial>()

  /* ---------------------------------------------------------------- */
  /* Terrain                                                           */
  /* ---------------------------------------------------------------- */

  function heightAt(x: number, z: number): number {
    const gx = x / 2 + (world.terrain.width - 1) / 2
    const gz = z / 2 + (world.terrain.depth - 1) / 2
    const x0 = Math.floor(gx)
    const z0 = Math.floor(gz)
    const fx = gx - x0
    const fz = gz - z0
    const sample = (ix: number, iz: number): number => {
      const cx = clamp(ix, 0, world.terrain.width - 1)
      const cz = clamp(iz, 0, world.terrain.depth - 1)
      return heights[cz * world.terrain.width + cx] ?? 0
    }
    const h00 = sample(x0, z0)
    const h10 = sample(x0 + 1, z0)
    const h01 = sample(x0, z0 + 1)
    const h11 = sample(x0 + 1, z0 + 1)
    return lerp(lerp(h00, h10, fx), lerp(h01, h11, fx), fz)
  }

  const terrainTexture = loader.load(base + world.terrain.texture)
  terrainTexture.colorSpace = THREE.SRGBColorSpace
  terrainTexture.flipY = false
  terrainTexture.wrapS = THREE.ClampToEdgeWrapping
  terrainTexture.wrapT = THREE.ClampToEdgeWrapping
  terrainTexture.anisotropy = Math.min(8, maxAnisotropy)

  const terrainStep = 2
  const terrainCols = Math.floor((world.terrain.width - 1) / terrainStep) + 1
  const terrainRows = Math.floor((world.terrain.depth - 1) / terrainStep) + 1
  const terrainPositions = new Float32Array(terrainCols * terrainRows * 3)
  const terrainUvs = new Float32Array(terrainCols * terrainRows * 2)
  const half = (world.terrain.width - 1) / 2

  let vertex = 0
  for (let gz = 0; gz < world.terrain.depth; gz += terrainStep) {
    for (let gx = 0; gx < world.terrain.width; gx += terrainStep) {
      const wx = (gx - half) * 2
      const wz = (gz - half) * 2
      terrainPositions[vertex * 3] = wx
      terrainPositions[vertex * 3 + 1] = heights[gz * world.terrain.width + gx] ?? 0
      terrainPositions[vertex * 3 + 2] = wz
      terrainUvs[vertex * 2] = (wx - world.terrain.worldMin) / world.terrain.worldSize
      terrainUvs[vertex * 2 + 1] = (wz - world.terrain.worldMin) / world.terrain.worldSize
      vertex++
    }
  }

  const terrainIndices = new Uint32Array((terrainCols - 1) * (terrainRows - 1) * 6)
  let index = 0
  for (let row = 0; row < terrainRows - 1; row++) {
    for (let col = 0; col < terrainCols - 1; col++) {
      const a = row * terrainCols + col
      const b = a + 1
      const c = a + terrainCols
      const d = c + 1
      terrainIndices[index++] = a
      terrainIndices[index++] = c
      terrainIndices[index++] = b
      terrainIndices[index++] = c
      terrainIndices[index++] = d
      terrainIndices[index++] = b
    }
  }

  const terrainGeometry = new THREE.BufferGeometry()
  terrainGeometry.setAttribute('position', new THREE.BufferAttribute(terrainPositions, 3))
  terrainGeometry.setAttribute('uv', new THREE.BufferAttribute(terrainUvs, 2))
  terrainGeometry.setIndex(new THREE.BufferAttribute(terrainIndices, 1))
  terrainGeometry.computeVertexNormals()
  terrainGeometry.computeBoundingSphere()

  const terrainMesh = new THREE.Mesh(
    terrainGeometry,
    new THREE.MeshStandardMaterial({
      map: terrainTexture,
      roughness: 0.98,
      metalness: 0,
    }),
  )
  terrainMesh.matrixAutoUpdate = false
  scene.add(terrainMesh)

  // Sea
  const waterGeometry = new THREE.PlaneGeometry(world.terrain.worldSize * 4, world.terrain.worldSize * 4)
  const waterMaterial = new THREE.MeshStandardMaterial({
    color: 0x1f78a8,
    transparent: true,
    opacity: 0.78,
    roughness: 0.18,
    metalness: 0.05,
    depthWrite: false,
  })
  const water = new THREE.Mesh(waterGeometry, waterMaterial)
  water.rotation.x = -Math.PI / 2
  water.position.y = world.terrain.seaLevel
  scene.add(water)

  /* ---------------------------------------------------------------- */
  /* Model meshes                                                      */
  /* ---------------------------------------------------------------- */

  function geometryFromGroup(group: ModelGroup): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute(
      'position',
      new THREE.BufferAttribute(
        new Float32Array(modelsBuffer, group.position.offset, group.position.count),
        3,
      ),
    )
    geometry.setAttribute(
      'normal',
      new THREE.BufferAttribute(
        new Float32Array(modelsBuffer, group.normal.offset, group.normal.count),
        3,
      ),
    )
    geometry.setAttribute(
      'uv',
      new THREE.BufferAttribute(new Float32Array(modelsBuffer, group.uv.offset, group.uv.count), 2),
    )
    if (group.colour) {
      geometry.setAttribute(
        'color',
        new THREE.BufferAttribute(
          new Float32Array(modelsBuffer, group.colour.offset, group.colour.count),
          4,
        ),
      )
    }
    geometry.setIndex(
      new THREE.BufferAttribute(
        new Uint32Array(modelsBuffer, group.indices.offset, group.indices.count),
        1,
      ),
    )
    geometry.computeBoundingSphere()
    return geometry
  }

  function buildModel(modelId: string, kind: 'car' | 'scenery' = 'car'): THREE.Group {
    const entry = models.models[modelId]
    const group = new THREE.Group()
    if (!entry) return group
    for (const part of entry.groups) {
      const material = materialFor(part.texture, kind, Boolean(part.colour))
      const mesh = new THREE.Mesh(geometryFromGroup(part), material)
      mesh.matrixAutoUpdate = false
      group.add(mesh)
    }
    return group
  }

  // Merged world scenery.
  for (const group of models.scenery) {
    const mesh = new THREE.Mesh(geometryFromGroup(group), materialFor(group.texture, 'scenery'))
    mesh.matrixAutoUpdate = false
    scene.add(mesh)
  }

  // The original road patch that sits on the terrain.
  const roadTextureKey = 'sandy island/textures/road2'
  const roadMaterial = materialFor(roadTextureKey, 'road')

  function buildRoadRibbon(trackDef: TrackDef, material: THREE.Material, yOffset: number): THREE.Mesh {
    const source = trackDef.path
    // Subdivide long AI-path segments so the ribbon follows rolling terrain.
    const points: { x: number; z: number; left: number; right: number }[] = []
    for (let i = 0; i < source.length; i++) {
      const a = source[i]
      const b = source[(i + 1) % source.length]
      const dx = b[0] - a[0]
      const dz = b[2] - a[2]
      const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / 4))
      for (let k = 0; k < steps; k++) {
        const t = k / steps
        points.push({
          x: a[0] + dx * t,
          z: a[2] + dz * t,
          left: a[3] + (b[3] - a[3]) * t,
          right: a[4] + (b[4] - a[4]) * t,
        })
      }
    }
    const positions: number[] = []
    const uvs: number[] = []
    const indices: number[] = []
    const columns = 5
    let distance = 0
    for (let i = 0; i < points.length; i++) {
      const current = points[i]
      const previous = points[(i - 1 + points.length) % points.length]
      const next = points[(i + 1) % points.length]
      const tx = next.x - previous.x
      const tz = next.z - previous.z
      const length = Math.hypot(tx, tz) || 1
      const nx = tz / length
      const nz = -tx / length
      // The centreline widths include the full verge. Keep a playable road
      // that still leaves room for four cars side by side.
      const left = clamp(current.left * 0.52, 4.5, 9)
      const right = clamp(current.right * 0.52, 4.5, 9)
      if (i > 0) distance += Math.hypot(current.x - previous.x, current.z - previous.z)
      for (let column = 0; column < columns; column++) {
        const t = column / (columns - 1)
        const offset = left - t * (left + right)
        const x = current.x + nx * offset
        const z = current.z + nz * offset
        positions.push(x, heightAt(x, z) + yOffset, z)
        uvs.push(t, distance / 18)
      }
      if (i < points.length - 1) {
        const row = i * columns
        const nextRow = row + columns
        for (let column = 0; column < columns - 1; column++) {
          const a = row + column
          const b = a + 1
          const c = nextRow + column
          const d = c + 1
          indices.push(a, c, b, b, c, d)
        }
      }
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
    geometry.setIndex(indices)
    geometry.computeVertexNormals()
    geometry.computeBoundingSphere()
    const mesh = new THREE.Mesh(geometry, material)
    mesh.matrixAutoUpdate = false
    return mesh
  }

  scene.add(buildRoadRibbon(track, roadMaterial, 0.14))

  // Checkpoint gates along the selected track.
  const gateModel = models.models[world.gateModel]
  if (gateModel) {
    pathData.gates.forEach((gate, i) => {
      const model = i === 0 ? world.startLightsModel : world.gateModel
      const bottom = world.gateHeights?.[i === 0 ? 'start_lights.MD2' : 'CP_medium.MD2']?.bottom ?? 1.6
      const gateGroup = buildModel(model, 'scenery')
      gateGroup.position.set(gate.x, heightAt(gate.x, gate.z) + bottom, gate.z)
      gateGroup.rotation.y = gate.yaw
      scene.add(gateGroup)
    })
  }

  // Finish line banner on the ground.
  {
    const gate = pathData.gates[0]
    const canvasTexture = makeCheckerTexture()
    const material = new THREE.MeshBasicMaterial({ map: canvasTexture, transparent: true })
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(10, 2.4), material)
    plane.rotation.x = -Math.PI / 2
    const group = new THREE.Group()
    group.position.set(gate.x, heightAt(gate.x, gate.z) + 0.09, gate.z)
    group.rotation.y = gate.yaw
    group.add(plane)
    scene.add(group)
  }

  /* ---------------------------------------------------------------- */
  /* Cars                                                              */
  /* ---------------------------------------------------------------- */

  function createCarVisual(def: CarDef): {
    root: THREE.Group
    tilt: THREE.Group
    wheels: THREE.Object3D[]
    frontWheels: THREE.Object3D[]
  } {
    const root = new THREE.Group()
    const tilt = new THREE.Group()
    root.add(tilt)
    tilt.add(buildModel(def.chassis, 'car'))

    const wheelTemplate = buildModel(def.wheel, 'car')
    const wheels: THREE.Object3D[] = []
    const frontWheels: THREE.Object3D[] = []
    const positions: [number, number][] = [
      [def.wheelX, def.wheelZ],
      [-def.wheelX, def.wheelZ],
      [def.wheelX, -def.wheelZ],
      [-def.wheelX, -def.wheelZ],
    ]
    positions.forEach(([x, z], i) => {
      const pivot = new THREE.Group()
      pivot.position.set(x, def.wheelRadius, z)
      const wheel = wheelTemplate.clone(true)
      wheel.rotation.x = 0
      pivot.add(wheel)
      tilt.add(pivot)
      wheels.push(wheel)
      if (i < 2) frontWheels.push(pivot)
    })

    const shadow = new THREE.Mesh(
      new THREE.CircleGeometry(1, 20),
      new THREE.MeshBasicMaterial({
        color: 0x000000,
        transparent: true,
        opacity: 0.26,
        depthWrite: false,
      }),
    )
    shadow.rotation.x = -Math.PI / 2
    shadow.scale.set(def.wheelX + 0.6, def.wheelZ + 0.7, 1)
    shadow.position.y = 0.05
    root.add(shadow)
    return { root, tilt, wheels, frontWheels }
  }

  const playerDef = world.cars.find((car) => car.id === 'player') ?? world.cars[0]
  const playerVisual = createCarVisual(playerDef)
  scene.add(playerVisual.root)

  const start = track.starts[0]
  const startPath = findNearest(pathData, start[0], start[2])
  const startS = startPath.s

  const aiDefs = world.cars.filter((car) => car.id !== 'player')
  const aiRacers: AiRacer[] = []
  for (let i = 0; i < Math.min(3, aiDefs.length); i++) {
    const def = aiDefs[i]
    const visual = createCarVisual(def)
    scene.add(visual.root)
    aiRacers.push({
      def,
      root: visual.root,
      tilt: visual.tilt,
      wheels: visual.wheels,
      frontWheels: visual.frontWheels,
      wheelRadius: def.wheelRadius,
      travel: -3 - i * 5,
      speed: 0,
      baseSpeed: 35 + i * 2.6,
      lane: i === 0 ? 4.2 : i === 1 ? -4.6 : 1.2,
    })
  }

  /* ---------------------------------------------------------------- */
  /* Player state                                                      */
  /* ---------------------------------------------------------------- */

  const player = {
    x: start[0],
    y: heightAt(start[0], start[2]) + 0.05,
    z: start[2],
    yaw: Math.atan2(start[3], start[4]),
    speed: 0,
    steer: 0,
    pitch: 0,
    roll: 0,
    pathS: startPath.s,
    lapsDone: 0,
    travel: 0,
    nextGate: 1,
    lastLapStart: 0,
    bestLap: null as number | null,
    finished: false,
    offRoad: false,
  }
  playerVisual.root.position.set(player.x, player.y, player.z)
  playerVisual.root.rotation.y = player.yaw

  const keys = new Set<string>()
  let countingDown = 3
  let raceTime = 0
  let phase: RaceHudState['phase'] = 'countdown'
  let elapsed = 0
  let finishedPosition = 1
  let disposed = false
  let lastHudUpdate = 0
  let cameraReady = false

  const keyDown = (event: KeyboardEvent) => {
    if (
      ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(event.code)
    ) {
      event.preventDefault()
    }
    keys.add(event.code)
    if (event.code === 'KeyR' && phase === 'racing' && !player.finished) {
      const reset = findNearest(pathData, player.x, player.z)
      const point = pointAt(pathData, reset.s)
      player.x = point.x
      player.z = point.z
      player.yaw = Math.atan2(point.tx, point.tz)
      player.speed = 0
    }
  }
  const keyUp = (event: KeyboardEvent) => {
    keys.delete(event.code)
  }
  const onBlur = () => keys.clear()
  window.addEventListener('keydown', keyDown, { passive: false })
  window.addEventListener('keyup', keyUp)
  window.addEventListener('blur', onBlur)

  if (import.meta.env.DEV) {
    Object.assign(globalThis, {
      __raceDebug: {
        player,
        pathData,
        aiRacers,
        track,
        camera,
        playerVisual,
        teleportToGate(index: number) {
          const gate = pathData.gates[index % pathData.gates.length]
          player.x = gate.x
          player.z = gate.z
          player.y = heightAt(gate.x, gate.z) + 0.06
          player.speed = 0
        },
        teleportToPath(s: number) {
          const point = pointAt(pathData, s)
          player.x = point.x
          player.z = point.z
          player.y = heightAt(point.x, point.z) + 0.06
          player.yaw = Math.atan2(point.tx, point.tz)
          player.speed = 0
        },
        tick(seconds = 1, size = 1 / 30) {
          const frames = Math.max(1, Math.round(seconds / size))
          for (let i = 0; i < frames; i++) step(size)
          renderer.render(scene, camera)
        },
        drive(seconds = 1, size = 1 / 30) {
          const frames = Math.max(1, Math.round(seconds / size))
          keys.add('KeyW')
          for (let i = 0; i < frames; i++) {
            const nearest = findNearest(pathData, player.x, player.z)
            const ahead = pointAt(pathData, nearest.s + 9)
            player.yaw = Math.atan2(ahead.x - player.x, ahead.z - player.z)
            step(size)
          }
          keys.delete('KeyW')
          renderer.render(scene, camera)
        },
      },
    })
  }

  /* ---------------------------------------------------------------- */
  /* Minimap                                                           */
  /* ---------------------------------------------------------------- */

  const minimapCanvas = hudRoot.querySelector<HTMLCanvasElement>('#race-minimap')
  const minimapContext = minimapCanvas?.getContext('2d') ?? null
  const minimapSize = 188
  const minimapBackground = document.createElement('canvas')
  minimapBackground.width = minimapSize
  minimapBackground.height = minimapSize
  const backgroundContext = minimapBackground.getContext('2d')
  let minimapImage: ImageBitmap | null = null
  const mapScale = minimapSize / world.terrain.worldSize
  const mapCoord = (value: number) => (value - world.terrain.worldMin) * mapScale

  void fetch(base + world.terrain.minimap)
    .then((response) => (response.ok ? response.blob() : Promise.reject(new Error('minimap'))))
    .then((blob) => globalThis.createImageBitmap(blob))
    .then((bitmap) => {
      if (disposed) {
        bitmap.close()
        return
      }
      minimapImage = bitmap
      drawMinimapBackground()
    })
    .catch(() => {
      // The outline and markers still work without the macro texture.
    })
  drawMinimapBackground()

  function drawMinimapBackground(): void {
    if (!backgroundContext) return
    backgroundContext.clearRect(0, 0, minimapSize, minimapSize)
    backgroundContext.fillStyle = '#182430'
    backgroundContext.fillRect(0, 0, minimapSize, minimapSize)
    if (minimapImage) backgroundContext.drawImage(minimapImage, 0, 0, minimapSize, minimapSize)
    backgroundContext.lineWidth = 1.4
    for (const other of world.tracks) {
      backgroundContext.strokeStyle = other.id === track.id ? 'rgba(255, 213, 52, 0.95)' : 'rgba(255, 255, 255, 0.18)'
      backgroundContext.beginPath()
      other.path.forEach((point, i) => {
        const x = mapCoord(point[0])
        const y = mapCoord(point[2])
        if (i === 0) backgroundContext.moveTo(x, y)
        else backgroundContext.lineTo(x, y)
      })
      backgroundContext.closePath()
      backgroundContext.stroke()
    }
  }

  function drawMinimap(): void {
    if (!minimapContext || !minimapCanvas) return
    minimapContext.clearRect(0, 0, minimapSize, minimapSize)
    minimapContext.drawImage(minimapBackground, 0, 0)
    // gates
    minimapContext.fillStyle = 'rgba(255, 255, 255, 0.55)'
    for (const gate of pathData.gates) {
      minimapContext.beginPath()
      minimapContext.arc(mapCoord(gate.x), mapCoord(gate.z), 2, 0, Math.PI * 2)
      minimapContext.fill()
    }
    // AI
    for (const racer of aiRacers) {
      minimapContext.fillStyle = racer.def.colour
      minimapContext.beginPath()
      minimapContext.arc(mapCoord(racer.root.position.x), mapCoord(racer.root.position.z), 2.6, 0, Math.PI * 2)
      minimapContext.fill()
    }
    // player
    const px = mapCoord(player.x)
    const py = mapCoord(player.z)
    minimapContext.fillStyle = '#ffffff'
    minimapContext.beginPath()
    minimapContext.arc(px, py, 3.6, 0, Math.PI * 2)
    minimapContext.fill()
    minimapContext.strokeStyle = '#111'
    minimapContext.lineWidth = 1
    minimapContext.stroke()
    minimapContext.strokeStyle = '#ffffff'
    minimapContext.lineWidth = 2
    minimapContext.beginPath()
    minimapContext.moveTo(px, py)
    minimapContext.lineTo(px + Math.sin(player.yaw) * 10, py + Math.cos(player.yaw) * 10)
    minimapContext.stroke()
  }

  /* ---------------------------------------------------------------- */
  /* Main loop                                                         */
  /* ---------------------------------------------------------------- */

  const resize = () => {
    const width = canvas.clientWidth || 1
    const height = canvas.clientHeight || 1
    renderer.setSize(width, height, false)
    camera.aspect = width / height
    camera.updateProjectionMatrix()
  }
  const observer = new ResizeObserver(resize)
  observer.observe(canvas)
  resize()

  let frame = 0
  let previous = performance.now()
  const cameraTarget = new THREE.Vector3()
  const cameraLook = new THREE.Vector3()

  function updatePlayer(dt: number): void {
    const forwardInput =
      (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) -
      (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0)
    const steerInput =
      (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) -
      (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0)
    const handbrake = keys.has('Space')
    const maxSpeed = player.offRoad ? 22 : 43

    player.steer = damp(player.steer, steerInput * 0.62, 9, dt)

    if (forwardInput > 0) {
      player.speed += 19 * dt
    } else if (forwardInput < 0) {
      if (player.speed > 0) player.speed -= 32 * dt
      else player.speed -= 11 * dt
    } else {
      player.speed *= Math.exp(-0.75 * dt)
    }
    if (handbrake) player.speed *= Math.exp(-2.4 * dt)
    player.speed = clamp(player.speed, -13, maxSpeed)

    const grip = Math.abs(player.speed) / 7
    const turnRate = player.steer * (1.55 - 0.55 * Math.min(1, Math.abs(player.speed) / 43))
    player.yaw += turnRate * Math.min(1, grip) * dt * (player.speed < 0 ? -1 : 1)

    const fx = Math.sin(player.yaw)
    const fz = Math.cos(player.yaw)
    const rx = Math.cos(player.yaw)
    const rz = -Math.sin(player.yaw)

    const hFront = heightAt(player.x + fx * 2.4, player.z + fz * 2.4)
    const hBack = heightAt(player.x - fx * 2.4, player.z - fz * 2.4)
    const hRight = heightAt(player.x + rx * 1.3, player.z + rz * 1.3)
    const hLeft = heightAt(player.x - rx * 1.3, player.z - rz * 1.3)

    player.speed -= clamp((hFront - hBack) / 4.8, -1.2, 1.2) * 13 * dt

    player.x += fx * player.speed * dt
    player.z += fz * player.speed * dt
    if (player.speed > 0) player.travel += player.speed * dt
    player.x = clamp(player.x, world.terrain.worldMin + 4, world.terrain.worldMin + world.terrain.worldSize - 4)
    player.z = clamp(player.z, world.terrain.worldMin + 4, world.terrain.worldMin + world.terrain.worldSize - 4)

    const ground = heightAt(player.x, player.z)
    const underwater = ground < world.terrain.seaLevel - 0.5
    if (underwater) player.speed *= Math.exp(-3.2 * dt)
    player.y = ground + 0.06

    const nearest = findNearest(pathData, player.x, player.z)
    player.offRoad = nearest.distance > nearest.halfWidth + 2.5
    player.pathS = nearest.s
    if (player.offRoad) player.speed *= Math.exp(-0.8 * dt)

    const gate = pathData.gates[player.nextGate % pathData.gates.length]
    const gateDistance = Math.hypot(gate.x - player.x, gate.z - player.z)
    if (gateDistance < 24 && Math.abs(gate.y - player.y) < 10 && phase === 'racing') {
      if (player.nextGate === 0) {
        const lapTime = raceTime - player.lastLapStart
        if (lapTime > 4 && (player.bestLap === null || lapTime < player.bestLap)) {
          player.bestLap = lapTime
        }
        player.lastLapStart = raceTime
        player.lapsDone++
        player.nextGate = 1
        if (player.lapsDone >= track.laps) {
          finishRace()
        }
      } else {
        player.nextGate = (player.nextGate + 1) % pathData.gates.length
      }
    }

    player.pitch = damp(player.pitch, -Math.atan2(hFront - hBack, 4.8), 8, dt)
    player.roll = damp(player.roll, Math.atan2(hRight - hLeft, 2.6), 8, dt)

    playerVisual.root.position.set(player.x, player.y, player.z)
    playerVisual.root.rotation.y = player.yaw
    playerVisual.tilt.rotation.x = player.pitch
    playerVisual.tilt.rotation.z = player.roll

    const wheelSpin = player.speed * dt / playerDef.wheelRadius
    for (const wheel of playerVisual.wheels) wheel.rotation.x -= wheelSpin
    for (const pivot of playerVisual.frontWheels) pivot.rotation.y = player.steer * 0.55
  }

  function updateAi(dt: number): void {
    const playerProgress = player.travel
    aiRacers.forEach((racer, i) => {
      const catchUp = clamp((playerProgress - racer.travel) / 120, -1.5, 2.5)
      const targetSpeed = phase === 'racing'
        ? racer.baseSpeed + catchUp * 1.4 + Math.sin(raceTime * 0.7 + i) * 0.4
        : 0
      racer.speed = damp(racer.speed, targetSpeed, 1.4, dt)
      racer.travel += racer.speed * dt
      const s = (((startS + racer.travel) % track.length) + track.length) % track.length
      const point = pointAt(pathData, s)
      const offX = point.nx * racer.lane
      const offZ = point.nz * racer.lane
      const x = point.x + offX
      const z = point.z + offZ
      const y = Math.max(heightAt(x, z), point.y - 1.4) + 0.1
      racer.root.position.set(x, y, z)
      racer.root.rotation.y = Math.atan2(point.tx, point.tz)
      const wheelSpin = racer.speed * dt / racer.wheelRadius
      for (const wheel of racer.wheels) wheel.rotation.x -= wheelSpin
      for (const pivot of racer.frontWheels) pivot.rotation.y = Math.sin(raceTime * 1.7 + i) * 0.12
      racer.tilt.rotation.x = damp(racer.tilt.rotation.x, 0, 4, dt)
    })
  }

  function finishRace(): void {
    if (player.finished) return
    player.finished = true
    phase = 'finished'
    let position = 1
    const playerProgress = player.travel
    for (const racer of aiRacers) {
      if (racer.travel > playerProgress + 1) position++
    }
    finishedPosition = position
    player.nextGate = 1
    onFinish({
      trackId: track.id,
      trackName: track.name,
      position,
      fieldSize: aiRacers.length + 1,
      time: raceTime,
      bestLap: player.bestLap ?? raceTime,
      laps: track.laps,
    })
  }

  function updateCamera(dt: number): void {
    const fx = Math.sin(player.yaw)
    const fz = Math.cos(player.yaw)
    const speedRatio = clamp(Math.abs(player.speed) / 43, 0, 1)
    const distance = 10.5 + speedRatio * 2.5
    const height = 4.3 + speedRatio * 1.0
    cameraTarget.set(player.x - fx * distance, player.y + height, player.z - fz * distance)
    const ground = heightAt(cameraTarget.x, cameraTarget.z) + 2.2
    if (cameraTarget.y < ground) cameraTarget.y = ground
    if (!cameraReady) {
      camera.position.copy(cameraTarget)
      cameraReady = true
    } else {
      const rate = 1 - Math.exp(-7 * dt)
      camera.position.lerp(cameraTarget, rate)
    }
    cameraLook.set(player.x + fx * 7, player.y + 1.5, player.z + fz * 7)
    camera.lookAt(cameraLook)
    const targetFov = 62 + speedRatio * 10
    camera.fov = damp(camera.fov, targetFov, 3, dt)
    camera.updateProjectionMatrix()
  }

  function step(dt: number): void {
    elapsed += dt

    if (countingDown > 0) {
      countingDown -= dt
      if (countingDown <= 0) {
        phase = 'racing'
        raceTime = 0
        player.lastLapStart = 0
        onState(buildHudState('GO'))
        lastHudUpdate = elapsed
      } else {
        phase = 'countdown'
      }
    } else if (phase === 'racing') {
      raceTime += dt
    }

    if (phase === 'racing') updatePlayer(dt)
    updateAi(dt)
    updateCamera(dt)
    drawMinimap()

    if (elapsed - lastHudUpdate > 0.08) {
      lastHudUpdate = elapsed
      onState(buildHudState())
    }
  }

  const animate = () => {
    if (disposed) return
    frame = requestAnimationFrame(animate)
    const now = performance.now()
    const dt = Math.min(0.05, (now - previous) / 1000)
    previous = now
    step(dt)
    renderer.render(scene, camera)
  }

  function buildHudState(forceCountdown?: string): RaceHudState {
    const countdown =
      forceCountdown ??
      (phase === 'countdown' ? String(Math.max(1, Math.ceil(countingDown))) : '')
    let position = 1
    const playerProgress = player.travel
    for (const racer of aiRacers) {
      if (racer.travel > playerProgress) position++
    }
    return {
      phase,
      countdown,
      speedKph: Math.round(Math.abs(player.speed) * 3.6),
      lap: Math.min(track.laps, player.lapsDone + 1),
      laps: track.laps,
      position: player.finished ? finishedPosition : position,
      fieldSize: aiRacers.length + 1,
      time: raceTime,
      bestLap: player.bestLap,
      nextGate: player.nextGate,
      gates: pathData.gates.length,
      offRoad: player.offRoad,
    }
  }

  animate()

  return {
    dispose() {
      disposed = true
      cancelAnimationFrame(frame)
      observer.disconnect()
      window.removeEventListener('keydown', keyDown)
      window.removeEventListener('keyup', keyUp)
      window.removeEventListener('blur', onBlur)
      scene.traverse((object) => {
        const mesh = object as THREE.Mesh
        mesh.geometry?.dispose()
        const material = mesh.material
        if (Array.isArray(material)) material.forEach((item) => item.dispose())
        else material?.dispose()
      })
      for (const texture of textureCache.values()) texture.dispose()
      terrainTexture.dispose()
      minimapImage?.close()
      renderer.dispose()
    },
  }
}

/* ------------------------------------------------------------------ */
/* Path helpers                                                       */
/* ------------------------------------------------------------------ */

function buildPath(track: TrackDef): PathData {
  const points: PathPoint[] = track.path.map((point) => ({
    x: point[0],
    y: point[1],
    z: point[2],
    left: point[3],
    right: point[4],
  }))
  const cumulative = [0]
  for (let i = 1; i < points.length; i++) {
    cumulative.push(
      cumulative[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z),
    )
  }
  const length = cumulative[cumulative.length - 1] || 1
  const path: PathData = { points, cumulative, length, gates: [] }

  // Anchor the start/finish gate at the grid, then space the rest of the
  // gates evenly along the centreline. A few original checkpoint records sit
  // on alternate routes far from the AI path, so even spacing keeps lap
  // detection reliable while still matching the checkpoint count.
  const grid = track.starts[0]
  let startS = 0
  if (grid) {
    let best = Infinity
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i]
      const b = points[i + 1]
      const dx = b.x - a.x
      const dz = b.z - a.z
      const lengthSq = dx * dx + dz * dz || 1
      const t = clamp(((grid[0] - a.x) * dx + (grid[2] - a.z) * dz) / lengthSq, 0, 1)
      const px = a.x + dx * t
      const pz = a.z + dz * t
      const distance = Math.hypot(grid[0] - px, grid[2] - pz)
      if (distance < best) {
        best = distance
        startS = cumulative[i] + Math.sqrt(lengthSq) * t
      }
    }
  }

  const gateCount = Math.max(4, track.gateCount)
  const gateOrigin = startS + 12
  for (let i = 0; i < gateCount; i++) {
    const s = gateOrigin + (i / gateCount) * length
    const point = pointAt(path, s)
    path.gates.push({
      x: point.x,
      y: point.y,
      z: point.z,
      yaw: Math.atan2(point.tx, point.tz),
      model: i === 0 ? 'start_lights.MD2' : 'CP_medium.MD2',
    })
  }
  return path
}

function pointAt(path: PathData, s: number): {
  x: number
  y: number
  z: number
  tx: number
  tz: number
  nx: number
  nz: number
} {
  const target = ((s % path.length) + path.length) % path.length
  let i = 0
  while (i < path.cumulative.length - 2 && path.cumulative[i + 1] < target) i++
  const a = path.points[i]
  const b = path.points[Math.min(path.points.length - 1, i + 1)]
  const segStart = path.cumulative[i]
  const segLength = Math.max(0.0001, path.cumulative[i + 1] - segStart)
  const t = clamp((target - segStart) / segLength, 0, 1)
  const dx = b.x - a.x
  const dz = b.z - a.z
  const length = Math.hypot(dx, dz) || 1
  return {
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    z: lerp(a.z, b.z, t),
    tx: dx / length,
    tz: dz / length,
    nx: dz / length,
    nz: -dx / length,
  }
}

function findNearest(path: PathData, x: number, z: number): NearestPath {
  let best: NearestPath = { s: 0, distance: Infinity, halfWidth: 14, index: 0 }
  for (let i = 0; i < path.points.length - 1; i++) {
    const a = path.points[i]
    const b = path.points[i + 1]
    const dx = b.x - a.x
    const dz = b.z - a.z
    const lengthSq = dx * dx + dz * dz || 1
    const t = clamp(((x - a.x) * dx + (z - a.z) * dz) / lengthSq, 0, 1)
    const px = a.x + dx * t
    const pz = a.z + dz * t
    const distance = Math.hypot(x - px, z - pz)
    if (distance < best.distance) {
      best = {
        s: path.cumulative[i] + Math.sqrt(lengthSq) * t,
        distance,
        halfWidth: clamp((a.left + a.right) / 2 * 0.52, 4.5, 9),
        index: i,
      }
    }
  }
  return best
}

/* ------------------------------------------------------------------ */
/* Procedural textures                                                */
/* ------------------------------------------------------------------ */

function makeCheckerTexture(): THREE.Texture {
  const size = 64
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const context = canvas.getContext('2d')
  if (context) {
    const cell = 8
    for (let y = 0; y < size / cell; y++) {
      for (let x = 0; x < size / cell; x++) {
        context.fillStyle = (x + y) % 2 === 0 ? '#f4f4f4' : '#151515'
        context.fillRect(x * cell, y * cell, cell, cell)
      }
    }
  }
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.wrapS = THREE.RepeatWrapping
  texture.wrapT = THREE.RepeatWrapping
  texture.repeat.set(4, 1)
  return texture
}

/* Kept for future HUD work: the scene does not need a format timer here. */
export function formatRaceTime(seconds: number): string {
  const safe = Math.max(0, seconds)
  const minutes = Math.floor(safe / 60)
  const rest = safe - minutes * 60
  return `${minutes}:${rest.toFixed(2).padStart(5, '0')}`
}

export { formatOrdinal }

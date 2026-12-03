import * as THREE from 'three'

export interface GarageScene {
  dispose(): void
}

function makeCar(): THREE.Group {
  const car = new THREE.Group()

  const bodyMat = new THREE.MeshStandardMaterial({
    color: 0xf6c51c,
    roughness: 0.35,
    metalness: 0.15,
  })
  const accentMat = new THREE.MeshStandardMaterial({
    color: 0xd8261f,
    roughness: 0.4,
    metalness: 0.1,
  })
  const darkMat = new THREE.MeshStandardMaterial({
    color: 0x1a1f2b,
    roughness: 0.6,
    metalness: 0.2,
  })
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x7fd4ff,
    roughness: 0.05,
    metalness: 0.4,
    transparent: true,
    opacity: 0.75,
  })
  const wheelMat = new THREE.MeshStandardMaterial({ color: 0x111318, roughness: 0.9 })
  const hubMat = new THREE.MeshStandardMaterial({
    color: 0xb9c2d4,
    roughness: 0.25,
    metalness: 0.8,
  })

  const chassis = new THREE.Mesh(new THREE.BoxGeometry(2.9, 0.46, 1.36), bodyMat)
  chassis.position.y = 0.62
  car.add(chassis)

  const nose = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.3, 1.2), accentMat)
  nose.position.set(1.72, 0.56, 0)
  car.add(nose)

  const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.56, 1.04), accentMat)
  cabin.position.set(-0.05, 1.08, 0)
  car.add(cabin)

  const windshield = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.34, 1.0), glassMat)
  windshield.position.set(0.62, 1.12, 0)
  windshield.rotation.z = -0.28
  car.add(windshield)

  const spoilerPostL = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.46, 0.1), darkMat)
  spoilerPostL.position.set(-1.38, 1.04, 0.46)
  car.add(spoilerPostL)
  const spoilerPostR = spoilerPostL.clone()
  spoilerPostR.position.z = -0.46
  car.add(spoilerPostR)

  const spoiler = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.1, 1.42), darkMat)
  spoiler.position.set(-1.42, 1.3, 0)
  car.add(spoiler)

  const headlightGeo = new THREE.BoxGeometry(0.12, 0.16, 0.28)
  const headlightMat = new THREE.MeshStandardMaterial({
    color: 0xfff6cf,
    emissive: 0xffe9a0,
    emissiveIntensity: 0.8,
  })
  for (const z of [-0.42, 0.42]) {
    const light = new THREE.Mesh(headlightGeo, headlightMat)
    light.position.set(2.18, 0.6, z)
    car.add(light)
  }

  const wheelGeo = new THREE.CylinderGeometry(0.4, 0.4, 0.3, 24)
  const hubGeo = new THREE.CylinderGeometry(0.2, 0.2, 0.32, 24)
  for (const x of [0.98, -0.98]) {
    for (const z of [0.74, -0.74]) {
      const wheel = new THREE.Mesh(wheelGeo, wheelMat)
      wheel.rotation.x = Math.PI / 2
      wheel.position.set(x, 0.42, z)
      car.add(wheel)

      const hub = new THREE.Mesh(hubGeo, hubMat)
      hub.rotation.x = Math.PI / 2
      hub.position.set(x, 0.42, z)
      car.add(hub)
    }
  }

  return car
}

export function createGarageScene(canvas: HTMLCanvasElement): GarageScene {
  let renderer: THREE.WebGLRenderer
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true })
  } catch {
    return { dispose() {} }
  }

  const reduceMotion =
    typeof window !== 'undefined'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false

  renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, 2))
  renderer.outputColorSpace = THREE.SRGBColorSpace

  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 100)
  camera.position.set(5.2, 3.4, 6.4)
  camera.lookAt(0, 0.85, 0)

  scene.add(new THREE.HemisphereLight(0xdfefff, 0x242a38, 1.35))

  const key = new THREE.DirectionalLight(0xffffff, 2.4)
  key.position.set(5, 8, 6)
  scene.add(key)

  const rim = new THREE.DirectionalLight(0xff5a3c, 1.1)
  rim.position.set(-6, 3, -4)
  scene.add(rim)

  const fill = new THREE.PointLight(0x4aa8ff, 14, 20)
  fill.position.set(1, 4, -5)
  scene.add(fill)

  const platform = new THREE.Mesh(
    new THREE.CylinderGeometry(2.75, 2.9, 0.18, 64),
    new THREE.MeshStandardMaterial({ color: 0x161b25, roughness: 0.85 }),
  )
  platform.position.y = -0.1
  scene.add(platform)

  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(2.78, 0.035, 12, 96),
    new THREE.MeshStandardMaterial({
      color: 0x3f4a60,
      emissive: 0x1f6feb,
      emissiveIntensity: 0.6,
    }),
  )
  ring.rotation.x = Math.PI / 2
  ring.position.y = 0.02
  scene.add(ring)

  const shadow = new THREE.Mesh(
    new THREE.CircleGeometry(1.95, 48),
    new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.32 }),
  )
  shadow.rotation.x = -Math.PI / 2
  shadow.position.y = 0.01
  scene.add(shadow)

  const car = makeCar()
  car.position.y = 0.12
  scene.add(car)

  let dragging = false
  let pointerId = -1
  let lastX = 0
  let targetRotation = -0.55
  car.rotation.y = targetRotation

  const onPointerDown = (event: PointerEvent) => {
    dragging = true
    pointerId = event.pointerId
    lastX = event.clientX
    canvas.setPointerCapture(event.pointerId)
  }
  const onPointerMove = (event: PointerEvent) => {
    if (!dragging || event.pointerId !== pointerId) return
    targetRotation += (event.clientX - lastX) * 0.01
    lastX = event.clientX
  }
  const onPointerUp = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return
    dragging = false
    pointerId = -1
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId)
  }

  canvas.addEventListener('pointerdown', onPointerDown)
  canvas.addEventListener('pointermove', onPointerMove)
  canvas.addEventListener('pointerup', onPointerUp)
  canvas.addEventListener('pointercancel', onPointerUp)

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

  const timer = new THREE.Timer()
  timer.connect(document)
  let frame = 0
  let disposed = false

  const animate = () => {
    if (disposed) return
    frame = requestAnimationFrame(animate)
    timer.update()
    const delta = Math.min(timer.getDelta(), 0.05)
    if (!dragging && !reduceMotion) targetRotation += delta * 0.35
    car.rotation.y += (targetRotation - car.rotation.y) * Math.min(1, delta * 8)
    ring.rotation.z += delta * 0.15
    renderer.render(scene, camera)
  }
  animate()

  return {
    dispose() {
      disposed = true
      cancelAnimationFrame(frame)
      observer.disconnect()
      canvas.removeEventListener('pointerdown', onPointerDown)
      canvas.removeEventListener('pointermove', onPointerMove)
      canvas.removeEventListener('pointerup', onPointerUp)
      canvas.removeEventListener('pointercancel', onPointerUp)
      timer.disconnect()
      scene.traverse((object) => {
        const mesh = object as THREE.Mesh
        mesh.geometry?.dispose()
        const material = mesh.material
        if (Array.isArray(material)) material.forEach((item) => item.dispose())
        else material?.dispose()
      })
      renderer.dispose()
    },
  }
}

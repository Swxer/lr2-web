import './style.css'
import { createGarageScene, type GarageScene } from './engine/garageScene.ts'
import {
  createRaceScene,
  formatRaceTime,
  formatOrdinal,
  type RaceResult,
  type RaceScene,
} from './engine/raceScene.ts'
import {
  clearSave,
  createNewSave,
  downloadSave,
  loadSave,
  pickSaveFile,
  storeSave,
  type SaveGame,
} from './save/index.ts'

interface AssetManifest {
  generatedAt: string
  fileCount: number
  totalBytes: number
  byExt: Record<string, number>
}

interface TrackPreview {
  id: number
  name: string
  length: number
  checkpoints: { x: number; z: number }[]
  path: number[][]
}

interface WorldPreview {
  tracks: TrackPreview[]
}

type Screen = 'title' | 'garage' | 'race-select' | 'race'

const TOTAL_SANDY_RACES = 4

const TRACK_INFO: Record<number, { blurb: string; difficulty: string }> = {
  1: { blurb: 'A tight seaside loop through the harbour.', difficulty: 'Easy' },
  2: { blurb: 'Flat out along the beach with wide sweeping turns.', difficulty: 'Easy' },
  3: { blurb: 'Long dune switchbacks and a climb through the rocks.', difficulty: 'Medium' },
  4: { blurb: 'The full island circuit. Every corner, one race.', difficulty: 'Hard' },
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GiB`
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`
  return `${Math.round(bytes / 1024)} KiB`
}

function raceKey(trackId: number): string {
  return `sandy-${trackId}`
}

function bestTimeKey(trackName: string): string {
  return `Sandy Bay · ${trackName}`
}

function trackPathSvg(path: number[][]): string {
  if (path.length < 2) return ''
  let minX = Infinity
  let maxX = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity
  for (const point of path) {
    minX = Math.min(minX, point[0])
    maxX = Math.max(maxX, point[0])
    minZ = Math.min(minZ, point[2])
    maxZ = Math.max(maxZ, point[2])
  }
  const span = Math.max(maxX - minX, maxZ - minZ) || 1
  const scale = 88 / span
  const offsetX = 6 + (88 - (maxX - minX) * scale) / 2
  const offsetY = 6 + (88 - (maxZ - minZ) * scale) / 2
  const mapped = path.map((point) => {
    const x = offsetX + (point[0] - minX) * scale
    const y = offsetY + (point[2] - minZ) * scale
    return [x, y] as const
  })
  const points = [...mapped, mapped[0]]
    .map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`)
    .join(' ')
  return `<svg viewBox="0 0 100 100" class="track-glyph" aria-hidden="true">
    <polyline points="${points}" fill="none" stroke="rgba(246,197,28,0.18)" stroke-width="5" stroke-linejoin="round" />
    <polyline points="${points}" fill="none" stroke="#f6c51c" stroke-width="2" stroke-linejoin="round" />
  </svg>`
}

export function startApp(app: HTMLElement): void {
  let save: SaveGame | null = loadSave()
  let screen: Screen = 'title'
  let manifest: AssetManifest | null = null
  let world: WorldPreview | null = null
  let scene: GarageScene | null = null
  let raceScene: RaceScene | null = null
  let raceToken = 0

  const loadManifest = async () => {
    try {
      const base = `${import.meta.env.BASE_URL}game/`
      const [manifestResponse, worldResponse] = await Promise.all([
        fetch(base + 'manifest.json'),
        fetch(base + 'world.json'),
      ])
      if (manifestResponse.ok) {
        manifest = (await manifestResponse.json()) as AssetManifest
      }
      if (worldResponse.ok) {
        world = (await worldResponse.json()) as WorldPreview
      }
      if (screen !== 'race') render()
    } catch {
      // Assets are optional until the track loader lands.
    }
  }

  const toast = (message: string, kind: 'info' | 'error' = 'info') => {
    const root = app.querySelector('#toast-root')
    if (!root) return
    const item = document.createElement('div')
    item.className = `toast toast-${kind}`
    item.textContent = message
    root.append(item)
    setTimeout(() => item.classList.add('toast-out'), 3200)
    setTimeout(() => item.remove(), 3600)
  }

  const closeModal = () => {
    const root = app.querySelector('#modal-root')
    if (root) root.innerHTML = ''
  }

  const openNewGameModal = () => {
    const root = app.querySelector('#modal-root')
    if (!root) return
    const replacing = save
      ? `<p class="modal-warning">This replaces your current save for <strong>${escapeHtml(save.profile.name)}</strong>. Download it first if you want to keep it.</p>`
      : ''
    root.innerHTML = `
      <div class="modal-backdrop" data-action="close-modal">
        <form class="modal" id="new-game-form">
          <p class="eyebrow">New game</p>
          <h2>Who is racing?</h2>
          ${replacing}
          <label class="field">
            <span>Driver name</span>
            <input name="name" maxlength="24" autocomplete="off" placeholder="Rookie" />
          </label>
          <div class="button-row">
            <button type="button" class="btn btn-quiet" data-action="close-modal">Cancel</button>
            <button type="submit" class="btn btn-primary">Start driving</button>
          </div>
        </form>
      </div>
    `
    const form = root.querySelector<HTMLFormElement>('#new-game-form')
    const input = form?.querySelector<HTMLInputElement>('input[name="name"]')
    input?.focus()
    form?.addEventListener('submit', (event) => {
      event.preventDefault()
      save = createNewSave(input?.value ?? '')
      storeSave(save)
      closeModal()
      screen = 'garage'
      render()
      toast(`Welcome, ${save.profile.name}.`)
    })
  }

  const handleImport = async () => {
    try {
      const imported = await pickSaveFile()
      if (!imported) return
      if (save && !confirm(`Replace "${save.profile.name}" with "${imported.profile.name}"?`)) {
        return
      }
      save = imported
      storeSave(save)
      screen = 'garage'
      render()
      toast(`Imported save for ${save.profile.name}.`)
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Could not read that save file.', 'error')
    }
  }

  const handleDownload = () => {
    if (!save) {
      toast('Start a game before downloading a save.', 'error')
      return
    }
    downloadSave(save)
    toast('Save downloaded.')
  }

  const handleDelete = () => {
    if (!save) return
    if (!confirm(`Delete the save for "${save.profile.name}"? This cannot be undone.`)) return
    clearSave()
    save = null
    screen = 'title'
    render()
    toast('Save deleted.')
  }

  const mountGarage = () => {
    scene?.dispose()
    scene = null
    const canvas = app.querySelector<HTMLCanvasElement>('.garage-canvas')
    if (canvas) scene = createGarageScene(canvas)
  }

  const handleRaceFinish = (result: RaceResult) => {
    if (!save) return
    const key = bestTimeKey(result.trackName)
    const previous = save.bestTimes[key]
    const newBest = previous === undefined || result.bestLap < previous
    const next = { ...save, adventure: { ...save.adventure, completedRaces: [...save.adventure.completedRaces] } }
    if (newBest) next.bestTimes = { ...next.bestTimes, [key]: result.bestLap }
    const id = raceKey(result.trackId)
    const firstFinish = !next.adventure.completedRaces.includes(id)
    if (firstFinish) next.adventure.completedRaces.push(id)
    const awarded = result.position === 1 && firstFinish
    if (awarded) next.adventure.goldBricks += 1
    save = { ...next, updatedAt: new Date().toISOString() }
    storeSave(save)
    showResults(result, newBest, previous, awarded)
  }

  const showResults = (
    result: RaceResult,
    newBest: boolean,
    previous?: number,
    awarded = false,
  ) => {
    const overlay = app.querySelector<HTMLDivElement>('#race-results')
    if (!overlay) return
    const won = result.position === 1
    overlay.hidden = false
    overlay.innerHTML = `
      <div class="results-card">
        <p class="eyebrow">${won ? 'Victory' : 'Race complete'}</p>
        <h2>${escapeHtml(result.trackName)}</h2>
        <div class="results-position">${formatOrdinal(result.position)}</div>
        <dl class="results-stats">
          <div><dt>Race time</dt><dd>${formatRaceTime(result.time)}</dd></div>
          <div><dt>Best lap</dt><dd>${formatRaceTime(result.bestLap)}</dd></div>
          <div><dt>Laps</dt><dd>${result.laps}</dd></div>
        </dl>
        <p class="results-note">
          ${
            newBest
              ? previous === undefined
                ? 'First lap time recorded for this track.'
                : `New best lap — ${formatRaceTime(previous)} beaten.`
              : `Track best stays at ${formatRaceTime(previous ?? result.bestLap)}.`
          }
        </p>
        ${awarded ? '<p class="results-reward">★ Gold brick earned</p>' : ''}
        <div class="button-row">
          <button class="btn btn-primary" data-action="race-again" data-track="${result.trackId}">Race again</button>
          <button class="btn btn-ghost" data-action="race-select">Choose track</button>
          <button class="btn btn-quiet" data-action="garage">Garage</button>
        </div>
      </div>
    `
    bindActions(overlay)
  }

  const mountRace = async (trackId: number) => {
    const token = ++raceToken
    const canvas = app.querySelector<HTMLCanvasElement>('.race-canvas')
    const hudRoot = app.querySelector<HTMLElement>('#race-hud')
    const loading = app.querySelector<HTMLElement>('#race-loading')
    if (!canvas || !hudRoot) return
    let lastCountdown = ''
    try {
      const active = await createRaceScene({
        canvas,
        hudRoot,
        trackId,
        onState: (state) => {
          if (token !== raceToken) return
          const lap = app.querySelector('#race-lap')
          const position = app.querySelector('#race-position')
          const field = app.querySelector('#race-field')
          const time = app.querySelector('#race-time')
          const speed = app.querySelector('#race-speed')
          const gate = app.querySelector('#race-gate')
          const best = app.querySelector('#race-best')
          const countdown = app.querySelector<HTMLElement>('#race-countdown')
          const offRoad = app.querySelector<HTMLElement>('#race-offroad')
          if (lap) lap.textContent = `${state.lap}/${state.laps}`
          if (position) position.textContent = formatOrdinal(state.position)
          if (field) field.textContent = `/${state.fieldSize}`
          if (time) time.textContent = formatRaceTime(state.time)
          if (speed) speed.textContent = String(state.speedKph)
          if (gate) gate.textContent = `${state.nextGate}/${state.gates}`
          if (best) best.textContent = state.bestLap === null ? '—' : formatRaceTime(state.bestLap)
          if (offRoad) offRoad.hidden = !state.offRoad
          if (countdown) {
            if (state.countdown) {
              countdown.textContent = state.countdown
              countdown.hidden = false
              countdown.classList.add('is-visible')
            } else if (lastCountdown === 'GO') {
              setTimeout(() => {
                countdown.classList.remove('is-visible')
                setTimeout(() => {
                  countdown.hidden = true
                }, 220)
              }, 550)
            } else if (state.phase === 'racing') {
              countdown.classList.remove('is-visible')
              countdown.hidden = true
            }
            lastCountdown = state.countdown
          }
        },
        onFinish: (result) => {
          if (token !== raceToken) return
          handleRaceFinish(result)
        },
      })
      if (token !== raceToken) {
        active.dispose()
        return
      }
      raceScene = active
      loading?.classList.add('is-hidden')
      canvas.classList.add('is-ready')
    } catch (error) {
      if (token !== raceToken) return
      toast(error instanceof Error ? error.message : 'Could not start the race.', 'error')
      screen = 'race-select'
      render()
    }
  }

  const renderTitle = (): string => {
    const hasSave = save !== null
    const name = save ? escapeHtml(save.profile.name) : ''
    const goldBricks = save?.adventure.goldBricks ?? 0
    const bestTimes = save ? Object.keys(save.bestTimes).length : 0

    return `
      <main class="screen">
        <section class="hero">
          <div class="hero-copy">
            <p class="eyebrow">Fan-made web port · 2001</p>
            <h1>LEGO Racers 2<br /><span>in your browser</span></h1>
            <p class="lede">
              Race the original worlds and keep your progress in a save file you own.
              Download it, import it, and continue on any device.
            </p>
            <div class="button-row">
              ${hasSave ? `<button class="btn btn-primary" data-action="continue">Continue as ${name}</button>` : ''}
              <button class="btn ${hasSave ? 'btn-ghost' : 'btn-primary'}" data-action="new-game">
                ${hasSave ? 'New game' : 'Start new game'}
              </button>
            </div>
            <div class="button-row secondary">
              <button class="btn btn-quiet" data-action="import">Import save</button>
              ${hasSave ? '<button class="btn btn-quiet" data-action="download">Download save</button>' : ''}
            </div>
            <p class="hint">
              ${
                hasSave
                  ? `Save ready · ${goldBricks} gold brick${goldBricks === 1 ? '' : 's'} · ${bestTimes} best time${bestTimes === 1 ? '' : 's'}`
                  : 'No save yet. Start a new game or import a .lr2save file.'
              }
            </p>
          </div>
          <div class="hero-art">
            <canvas class="garage-canvas" aria-label="A LEGO-style race car on a turntable"></canvas>
            <span class="art-caption">Drag to spin</span>
          </div>
        </section>

        <section class="feature-grid">
          <article class="feature-card">
            <span class="feature-index">01</span>
            <h2>Original assets</h2>
            <p>Textures, models, sounds and worlds are read from your own copy of the game.</p>
          </article>
          <article class="feature-card">
            <span class="feature-index">02</span>
            <h2>Save anywhere</h2>
            <p>Progress lives in local storage and exports to a single portable file.</p>
          </article>
          <article class="feature-card">
            <span class="feature-index">03</span>
            <h2>Built in the open</h2>
            <p>Extraction, format decoding and the racing engine land in staged milestones.</p>
          </article>
        </section>
      </main>
    `
  }

  const renderGarage = (): string => {
    if (!save) return renderTitle()
    const name = escapeHtml(save.profile.name)
    const completed = save.adventure.completedRaces.length
    const progress = Math.min(100, Math.round((completed / TOTAL_SANDY_RACES) * 100))
    const times = Object.entries(save.bestTimes)
    const timeRows =
      times.length > 0
        ? times
            .map(
              ([track, time]) =>
                `<div class="time-row"><span>${escapeHtml(track)}</span><strong>${formatRaceTime(time)}</strong></div>`,
            )
            .join('')
        : '<p class="hint">No lap times yet. They will appear here after your first race.</p>'

    return `
      <main class="screen">
        <section class="garage-head">
          <div>
            <p class="eyebrow">Garage</p>
            <h1>${name}</h1>
            <p class="lede">This save lives in your browser. Download it to carry your progress anywhere.</p>
          </div>
          <div class="button-row">
            <button class="btn btn-primary" data-action="download">Download save</button>
            <button class="btn btn-quiet" data-action="import">Import save</button>
            <button class="btn btn-quiet" data-action="back">Title screen</button>
          </div>
        </section>

        <div class="garage-grid">
          <div class="panel art-panel">
            <canvas class="garage-canvas" aria-label="A LEGO-style race car on a turntable"></canvas>
          </div>
          <div class="panel">
            <h2>Driver</h2>
            <dl class="stat-list">
              <div><dt>Gold bricks</dt><dd>${save.adventure.goldBricks}</dd></div>
              <div><dt>Worlds unlocked</dt><dd>${save.adventure.unlockedWorlds.length}</dd></div>
              <div><dt>Races completed</dt><dd>${completed}</dd></div>
              <div><dt>Best times</dt><dd>${times.length}</dd></div>
            </dl>
            <h2>Adventure</h2>
            <div class="progress" aria-label="Adventure progress"><span style="width: ${progress}%"></span></div>
            <p class="hint">Sandy Bay · ${completed} of ${TOTAL_SANDY_RACES} races</p>
            <h2>Best times</h2>
            <div class="time-list">${timeRows}</div>
            <div class="danger-zone">
              <button class="btn btn-danger" data-action="delete">Delete save</button>
            </div>
          </div>
        </div>

        <section class="panel track-panel">
          <div>
            <p class="eyebrow">Adventure</p>
            <h2>Sandy Bay</h2>
            <p class="lede">
              ${
                completed >= TOTAL_SANDY_RACES
                  ? 'Every Sandy Bay race is complete. Time to chase a clean sweep.'
                  : 'Pick a track and line up on the grid. Win races to collect gold bricks.'
              }
            </p>
          </div>
          <div class="track-badges">
            <span class="badge ${manifest ? 'badge-ok' : 'badge-warn'}">
              ${manifest ? `${manifest.fileCount.toLocaleString()} assets cataloged` : 'Run npm run assets'}
            </span>
            <button class="btn btn-primary" data-action="race-select">Choose track</button>
          </div>
        </section>
      </main>
    `
  }

  const renderRaceSelect = (): string => {
    if (!save) return renderTitle()
    const tracks: TrackPreview[] =
      world?.tracks ??
      [1, 2, 3, 4].map((id) => ({
        id,
        name: ['Cove Circuit', 'Beach Sprint', 'Dune Pass', 'Island Grand Prix'][id - 1],
        length: 0,
        checkpoints: [],
        path: [],
      }))
    const cards = tracks
      .map((track) => {
        const info = TRACK_INFO[track.id] ?? { blurb: '', difficulty: 'Medium' }
        const best = save?.bestTimes[bestTimeKey(track.name)]
        const completed = save?.adventure.completedRaces.includes(raceKey(track.id))
        return `
          <article class="race-card">
            <div class="race-card-art">
              ${trackPathSvg(track.path)}
              <span class="race-card-length">${track.length > 0 ? `${track.length} m` : '—'}</span>
            </div>
            <div class="race-card-body">
              <div class="race-card-title">
                <h2>${escapeHtml(track.name)}</h2>
                <span class="badge badge-muted">${info.difficulty}</span>
              </div>
              <p class="hint">${escapeHtml(info.blurb)}</p>
              <dl class="race-card-stats">
                <div><dt>Best lap</dt><dd>${best === undefined ? '—' : formatRaceTime(best)}</dd></div>
                <div><dt>Status</dt><dd>${completed ? 'Complete' : 'Not raced'}</dd></div>
              </dl>
              <button class="btn btn-primary" data-action="start-race" data-track="${track.id}">
                Race
              </button>
            </div>
          </article>
        `
      })
      .join('')

    return `
      <main class="screen">
        <section class="garage-head">
          <div>
            <p class="eyebrow">Sandy Bay · Choose track</p>
            <h1>Pick your race</h1>
            <p class="lede">Four circuits across the island. Best laps are saved to your profile.</p>
          </div>
          <div class="button-row">
            <button class="btn btn-quiet" data-action="garage">Garage</button>
            <button class="btn btn-quiet" data-action="back">Title screen</button>
          </div>
        </section>
        <section class="race-grid">${cards}</section>
      </main>
    `
  }

  let pendingTrackId = 1

  const renderRace = (): string => {
    if (!save) return renderTitle()
    const trackId = pendingTrackId
    const track = world?.tracks.find((item) => item.id === trackId)
    const name = track?.name ?? `Track ${trackId}`
    return `
      <main class="race-screen" data-track="${trackId}">
        <canvas class="race-canvas" aria-label="Race view"></canvas>
        <div class="race-hud" id="race-hud">
          <div class="race-hud-top">
            <button class="race-quit" data-action="quit-race" aria-label="Quit race">Quit</button>
            <div class="race-chip"><span>Lap</span><strong id="race-lap">1/2</strong></div>
            <div class="race-chip race-chip-big">
              <span>Position</span>
              <strong><b id="race-position">1st</b><small id="race-field">/4</small></strong>
            </div>
            <div class="race-chip"><span>Time</span><strong id="race-time">0:00.00</strong></div>
            <div class="race-chip"><span>Best lap</span><strong id="race-best">—</strong></div>
          </div>
          <div class="race-countdown" id="race-countdown" hidden></div>
          <div class="race-hud-bottom">
            <div class="race-minimap-wrap">
              <canvas id="race-minimap" width="188" height="188" aria-label="Track minimap"></canvas>
              <span class="race-minimap-label">${escapeHtml(name)}</span>
            </div>
            <div class="race-speed">
              <strong id="race-speed">0</strong>
              <span>km/h</span>
              <span class="race-offroad" id="race-offroad" hidden>Off road</span>
            </div>
            <div class="race-chip"><span>Checkpoint</span><strong id="race-gate">1/8</strong></div>
          </div>
        </div>
        <div class="race-loading" id="race-loading">
          <div class="spinner"></div>
          <p>Building ${escapeHtml(name)}…</p>
        </div>
        <div class="race-results" id="race-results" hidden></div>
      </main>
    `
  }

  const bindActions = (root: ParentNode) => {
    root.querySelectorAll<HTMLElement>('[data-action]').forEach((element) => {
      element.addEventListener('click', (event) => {
        const action = element.dataset.action
        if (action === 'close-modal' && event.target !== element) return
        switch (action) {
          case 'home':
          case 'back':
            screen = 'title'
            render()
            break
          case 'new-game':
            openNewGameModal()
            break
          case 'continue':
            if (save) {
              screen = 'garage'
              render()
            }
            break
          case 'garage':
            screen = 'garage'
            render()
            break
          case 'race-select':
            screen = 'race-select'
            render()
            break
          case 'start-race': {
            const id = Number(element.dataset.track ?? '1')
            pendingTrackId = id
            screen = 'race'
            render()
            break
          }
          case 'race-again': {
            pendingTrackId = Number(element.dataset.track ?? pendingTrackId)
            screen = 'race'
            render()
            break
          }
          case 'quit-race':
            screen = 'race-select'
            render()
            break
          case 'import':
            void handleImport()
            break
          case 'download':
            handleDownload()
            break
          case 'delete':
            handleDelete()
            break
          case 'close-modal':
            closeModal()
            break
          default:
            break
        }
      })
    })
  }

  const render = () => {
    scene?.dispose()
    scene = null
    raceScene?.dispose()
    raceScene = null
    raceToken++

    const assetLabel = manifest
      ? `${manifest.fileCount.toLocaleString()} assets · ${formatBytes(manifest.totalBytes)}`
      : 'Assets not built'
    const assetClass = manifest ? 'pill-ok' : 'pill-warn'
    const isRace = screen === 'race'

    const content =
      screen === 'garage'
        ? renderGarage()
        : screen === 'race-select'
          ? renderRaceSelect()
          : screen === 'race'
            ? renderRace()
            : renderTitle()

    app.innerHTML = `
      <div class="app-shell ${isRace ? 'app-shell-race' : ''}" ${isRace ? `data-track="${pendingTrackId}"` : ''}>
        ${
          isRace
            ? ''
            : `<header class="topbar">
          <button class="brand" data-action="home" aria-label="Title screen">
            <span class="brand-badge">LR2</span>
            <span class="brand-text">Racers <em>Web</em></span>
          </button>
          <div class="topbar-right">
            <span class="pill ${assetClass}">${assetLabel}</span>
          </div>
        </header>`
        }
        ${content}
        ${
          isRace
            ? ''
            : `<footer class="footer">
          <span>Fan project. Game assets are not distributed with this build.</span>
          <span>LEGO Racers 2 © LEGO Media / Attention To Detail.</span>
        </footer>`
        }
        <div id="toast-root"></div>
        <div id="modal-root"></div>
      </div>
    `

    bindActions(app)

    if (screen === 'garage' || screen === 'title') mountGarage()
    if (screen === 'race') void mountRace(pendingTrackId)
  }

  render()
  void loadManifest()
}

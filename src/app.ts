import './style.css'
import { createGarageScene, type GarageScene } from './engine/garageScene.ts'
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

type Screen = 'title' | 'garage'

const TOTAL_SANDY_RACES = 4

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

function formatTime(seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  const rest = seconds - minutes * 60
  return `${minutes}:${rest.toFixed(2).padStart(5, '0')}`
}

export function startApp(app: HTMLElement): void {
  let save: SaveGame | null = loadSave()
  let screen: Screen = 'title'
  let manifest: AssetManifest | null = null
  let scene: GarageScene | null = null

  const loadManifest = async () => {
    try {
      const response = await fetch(`${import.meta.env.BASE_URL}game/manifest.json`)
      if (!response.ok) return
      manifest = (await response.json()) as AssetManifest
      render()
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

  const mountScene = () => {
    scene?.dispose()
    scene = null
    const canvas = app.querySelector<HTMLCanvasElement>('.garage-canvas')
    if (canvas) scene = createGarageScene(canvas)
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
                `<div class="time-row"><span>${escapeHtml(track)}</span><strong>${formatTime(time)}</strong></div>`,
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
            <p class="eyebrow">Next milestone</p>
            <h2>Sandy Bay</h2>
            <p class="lede">
              The archive is unpacked. Terrain, track layout and physics are the next step
              on the roadmap.
            </p>
          </div>
          <div class="track-badges">
            <span class="badge ${manifest ? 'badge-ok' : 'badge-warn'}">
              ${manifest ? `${manifest.fileCount.toLocaleString()} assets cataloged` : 'Run npm run assets'}
            </span>
            <span class="badge badge-muted">Track loader in progress</span>
          </div>
        </section>
      </main>
    `
  }

  const render = () => {
    scene?.dispose()
    scene = null

    const assetLabel = manifest
      ? `${manifest.fileCount.toLocaleString()} assets · ${formatBytes(manifest.totalBytes)}`
      : 'Assets not built'
    const assetClass = manifest ? 'pill-ok' : 'pill-warn'

    app.innerHTML = `
      <div class="app-shell">
        <header class="topbar">
          <button class="brand" data-action="home" aria-label="Title screen">
            <span class="brand-badge">LR2</span>
            <span class="brand-text">Racers <em>Web</em></span>
          </button>
          <div class="topbar-right">
            <span class="pill ${assetClass}">${assetLabel}</span>
          </div>
        </header>
        ${screen === 'garage' ? renderGarage() : renderTitle()}
        <footer class="footer">
          <span>Fan project. Game assets are not distributed with this build.</span>
          <span>LEGO Racers 2 © LEGO Media / Attention To Detail.</span>
        </footer>
        <div id="toast-root"></div>
        <div id="modal-root"></div>
      </div>
    `

    app.querySelectorAll<HTMLElement>('[data-action]').forEach((element) => {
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

    mountScene()
  }

  render()
  void loadManifest()
}

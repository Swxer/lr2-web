export const SAVE_FORMAT = 'lr2web.save'
export const SAVE_VERSION = 1

export interface Profile {
  name: string
  characterId: string | null
  carId: string | null
}

export interface AdventureProgress {
  started: boolean
  currentWorld: string | null
  goldBricks: number
  unlockedWorlds: string[]
  completedRaces: string[]
}

export interface Settings {
  musicVolume: number
  sfxVolume: number
  catchUp: boolean
}

export interface SaveGame {
  format: typeof SAVE_FORMAT
  version: number
  createdAt: string
  updatedAt: string
  profile: Profile
  adventure: AdventureProgress
  settings: Settings
  bestTimes: Record<string, number>
}

export class SaveError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SaveError'
  }
}

function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function asNumber(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

function asBoolean(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function asTimeMap(value: unknown): Record<string, number> {
  const source = asObject(value)
  if (!source) return {}
  const out: Record<string, number> = {}
  for (const [key, time] of Object.entries(source)) {
    if (typeof time === 'number' && Number.isFinite(time) && time >= 0) out[key] = time
  }
  return out
}

export function sanitizeName(name: string): string {
  const cleaned = name.replace(/\s+/g, ' ').trim().slice(0, 24)
  return cleaned.length > 0 ? cleaned : 'Rookie'
}

export function createNewSave(name: string): SaveGame {
  const now = new Date().toISOString()
  return {
    format: SAVE_FORMAT,
    version: SAVE_VERSION,
    createdAt: now,
    updatedAt: now,
    profile: {
      name: sanitizeName(name),
      characterId: null,
      carId: null,
    },
    adventure: {
      started: true,
      currentWorld: 'sandy-bay',
      goldBricks: 0,
      unlockedWorlds: ['sandy-bay'],
      completedRaces: [],
    },
    settings: {
      musicVolume: 0.7,
      sfxVolume: 0.8,
      catchUp: true,
    },
    bestTimes: {},
  }
}

/**
 * Normalizes any parsed value into a SaveGame, filling gaps with defaults.
 * This is the migration path for older or hand-edited save files.
 */
export function normalizeSave(value: unknown): SaveGame {
  const root = asObject(value)
  if (!root) throw new SaveError('Save file is not a JSON object.')

  if (root.format !== undefined && root.format !== SAVE_FORMAT) {
    throw new SaveError('This file is not a LEGO Racers 2 Web save.')
  }

  const profile = asObject(root.profile)
  const adventure = asObject(root.adventure)
  const settings = asObject(root.settings)

  const now = new Date().toISOString()
  const version = typeof root.version === 'number' ? root.version : 0
  if (version > SAVE_VERSION) {
    throw new SaveError(
      `Save version ${version} is newer than this build supports (${SAVE_VERSION}).`,
    )
  }

  const unlockedWorlds = asStringArray(adventure?.unlockedWorlds)
  if (unlockedWorlds.length === 0) unlockedWorlds.push('sandy-bay')

  return {
    format: SAVE_FORMAT,
    version: SAVE_VERSION,
    createdAt: asString(root.createdAt, now),
    updatedAt: asString(root.updatedAt, now),
    profile: {
      name: sanitizeName(asString(profile?.name, 'Rookie')),
      characterId: asNullableString(profile?.characterId),
      carId: asNullableString(profile?.carId),
    },
    adventure: {
      started: asBoolean(adventure?.started, true),
      currentWorld: asNullableString(adventure?.currentWorld),
      goldBricks: Math.round(asNumber(adventure?.goldBricks, 0, 0, 9999)),
      unlockedWorlds,
      completedRaces: asStringArray(adventure?.completedRaces),
    },
    settings: {
      musicVolume: asNumber(settings?.musicVolume, 0.7, 0, 1),
      sfxVolume: asNumber(settings?.sfxVolume, 0.8, 0, 1),
      catchUp: asBoolean(settings?.catchUp, true),
    },
    bestTimes: asTimeMap(root.bestTimes),
  }
}

export function serializeSave(save: SaveGame): string {
  return JSON.stringify(save, null, 2)
}

export function parseSave(text: string): SaveGame {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new SaveError('Save file is not valid JSON.')
  }
  return normalizeSave(parsed)
}

export function touchSave(save: SaveGame): SaveGame {
  return { ...save, updatedAt: new Date().toISOString() }
}

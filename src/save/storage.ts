import { parseSave, serializeSave, type SaveGame } from './types.ts'

const STORAGE_KEY = 'lr2web.save.v1'

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

export function loadSave(): SaveGame | null {
  const store = storage()
  if (!store) return null
  const raw = store.getItem(STORAGE_KEY)
  if (!raw) return null
  try {
    return parseSave(raw)
  } catch {
    return null
  }
}

export function storeSave(save: SaveGame): void {
  const store = storage()
  if (!store) return
  store.setItem(STORAGE_KEY, serializeSave(save))
}

export function clearSave(): void {
  const store = storage()
  if (!store) return
  store.removeItem(STORAGE_KEY)
}

export function hasStoredSave(): boolean {
  return loadSave() !== null
}

import { parseSave, serializeSave, type SaveGame } from './types.ts'

const SAVE_EXTENSION = '.lr2save'

export function saveFileName(save: SaveGame): string {
  const name = save.profile.name.replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '') || 'racer'
  const date = new Date().toISOString().slice(0, 10)
  return `LR2-${name}-${date}${SAVE_EXTENSION}`
}

export function saveToBlob(save: SaveGame): Blob {
  return new Blob([serializeSave(save)], { type: 'application/json' })
}

export function downloadSave(save: SaveGame): void {
  const url = URL.createObjectURL(saveToBlob(save))
  const link = document.createElement('a')
  link.href = url
  link.download = saveFileName(save)
  document.body.append(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

export async function readSaveFile(file: File): Promise<SaveGame> {
  const text = await file.text()
  return parseSave(text)
}

/** Opens a file picker and resolves with the imported save, or null if cancelled. */
export function pickSaveFile(): Promise<SaveGame | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = `${SAVE_EXTENSION},.json,application/json`
    input.addEventListener('change', async () => {
      const file = input.files?.[0]
      if (!file) {
        resolve(null)
        return
      }
      try {
        resolve(await readSaveFile(file))
      } catch (error) {
        reject(error)
      }
    })
    input.addEventListener('cancel', () => resolve(null))
    input.click()
  })
}

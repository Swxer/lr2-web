import { describe, expect, it } from 'vitest'
import {
  SAVE_FORMAT,
  SAVE_VERSION,
  SaveError,
  createNewSave,
  normalizeSave,
  parseSave,
  sanitizeName,
  serializeSave,
} from './types.ts'
import { saveFileName } from './transfer.ts'

describe('createNewSave', () => {
  it('starts a fresh adventure in Sandy Bay', () => {
    const save = createNewSave('  Test   Driver  ')
    expect(save.format).toBe(SAVE_FORMAT)
    expect(save.version).toBe(SAVE_VERSION)
    expect(save.profile.name).toBe('Test Driver')
    expect(save.adventure.goldBricks).toBe(0)
    expect(save.adventure.unlockedWorlds).toEqual(['sandy-bay'])
    expect(save.bestTimes).toEqual({})
  })

  it('falls back to Rookie for an empty name', () => {
    expect(createNewSave('   ').profile.name).toBe('Rookie')
  })

  it('caps names at 24 characters', () => {
    expect(sanitizeName('a'.repeat(40))).toHaveLength(24)
  })
})

describe('serializeSave / parseSave', () => {
  it('round-trips a save file', () => {
    const save = createNewSave('Round Trip')
    save.bestTimes['sandy-bay/1'] = 74.32
    const parsed = parseSave(serializeSave(save))
    expect(parsed.profile.name).toBe('Round Trip')
    expect(parsed.bestTimes['sandy-bay/1']).toBeCloseTo(74.32)
  })

  it('rejects invalid JSON', () => {
    expect(() => parseSave('{ nope')).toThrow(SaveError)
  })

  it('rejects non-object JSON', () => {
    expect(() => parseSave('[]')).toThrow(SaveError)
  })

  it('rejects a different file format', () => {
    expect(() => parseSave(JSON.stringify({ format: 'something-else' }))).toThrow(
      /not a LEGO Racers 2 Web save/,
    )
  })

  it('rejects saves from a newer build', () => {
    expect(() =>
      parseSave(JSON.stringify({ format: SAVE_FORMAT, version: SAVE_VERSION + 1 })),
    ).toThrow(/newer than this build/)
  })
})

describe('normalizeSave migration', () => {
  it('fills missing fields with defaults', () => {
    const migrated = normalizeSave({ format: SAVE_FORMAT, version: 0 })
    expect(migrated.version).toBe(SAVE_VERSION)
    expect(migrated.profile.name).toBe('Rookie')
    expect(migrated.adventure.unlockedWorlds).toEqual(['sandy-bay'])
    expect(migrated.settings.musicVolume).toBe(0.7)
    expect(migrated.settings.catchUp).toBe(true)
  })

  it('clamps out-of-range values', () => {
    const migrated = normalizeSave({
      format: SAVE_FORMAT,
      version: 1,
      adventure: { goldBricks: 999999 },
      settings: { musicVolume: 4, sfxVolume: -2 },
      bestTimes: { good: 12.5, bad: -1, worse: Number.NaN, nope: 'fast' },
    })
    expect(migrated.adventure.goldBricks).toBe(9999)
    expect(migrated.settings.musicVolume).toBe(1)
    expect(migrated.settings.sfxVolume).toBe(0)
    expect(migrated.bestTimes).toEqual({ good: 12.5 })
  })

  it('ignores unknown fields', () => {
    const migrated = normalizeSave({
      format: SAVE_FORMAT,
      version: 1,
      profile: { name: 'Aj', hacked: true },
      extra: { nope: true },
    })
    expect(migrated.profile.name).toBe('Aj')
    expect('extra' in migrated).toBe(false)
  })
})

describe('saveFileName', () => {
  it('builds a safe download name', () => {
    const save = createNewSave('Cool Driver!')
    const name = saveFileName(save)
    expect(name).toMatch(/^LR2-Cool_Driver-\d{4}-\d{2}-\d{2}\.lr2save$/)
  })
})

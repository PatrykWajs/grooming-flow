import 'fake-indexeddb/auto'
import { strToU8, zipSync } from 'fflate'
import { beforeEach, describe, expect, it } from 'vitest'
import { loadEngineData } from '../engine/testing/loadData'
import { db } from '../data/db'
import { buildItem } from '../data/items'
import { BACKUP_INVALID, BACKUP_NEWER, importBackup } from './backup'

const data = loadEngineData()
const zipOf = (json: unknown) => new Blob([zipSync({ 'data.json': strToU8(JSON.stringify(json)) }) as BlobPart])

describe('restore (QA 2026-12-09)', () => {
  beforeEach(async () => {
    await db.delete()
    await db.open()
  })

  it('skips a record the app cannot show and recounts wears from the history', async () => {
    const shirt = buildItem(data.taxonomy, { category: 'tops', subcategory: 'dress-shirt', colourPrimary: 'white', pattern: 'solid', material: 'cotton' })
    const file = zipOf({
      app: 'groomingflow', version: 2, exportedAt: '2026-12-09T10:00:00Z',
      items: [{ ...shirt, wearCount: 0, lastWorn: null }, { id: 'broken-only-an-id' }],
      outfits: [], moments: [], occasions: [], settings: [], preferences: [], blobs: [],
      wearEntries: [{ id: 'w1', itemId: shirt.id, date: '2026-12-01', outfitId: 'o1' }, { id: 'w2', itemId: shirt.id, date: '2026-12-03', outfitId: 'o2' }],
    })
    const result = await importBackup(file)
    expect(result.items).toBe(1)
    expect(await db.items.count()).toBe(1)
    const restored = (await db.items.get(shirt.id))!
    expect(restored.wearCount).toBe(2)
    expect(restored.lastWorn).toBe('2026-12-03')
  })

  it('a wrong file gives one translated error, a newer backup another', async () => {
    await expect(importBackup(new Blob(['not a zip']))).rejects.toThrow(BACKUP_INVALID)
    await expect(importBackup(zipOf({ hello: 1 }))).rejects.toThrow(BACKUP_INVALID)
    await expect(importBackup(zipOf({ app: 'groomingflow', version: 99, items: [] }))).rejects.toThrow(BACKUP_NEWER)
  })
})

describe('restore cannot break the app (security pass 2026-12-09)', () => {
  beforeEach(async () => {
    await db.delete()
    await db.open()
  })

  it('drops rows the screens cannot read, keeps only photo blobs, and keeps settings in their own types', async () => {
    const { zipSync: zip } = await import('fflate')
    const files = {
      'data.json': strToU8(JSON.stringify({
        app: 'groomingflow', version: 2, exportedAt: '2026-12-09T10:00:00Z',
        items: [], occasions: [], preferences: [{ id: 'p1' }],
        outfits: [{ id: 'o-bad' }, { id: 'o-ok', itemIds: ['a'], slots: { base: 'a' } }],
        moments: [{ id: 'm-bad' }],
        wearEntries: [{ id: 'w-bad', itemId: 5 }],
        settings: [{ id: 'settings', washDefaults: null, washReturnDays: 'three', lat: 37.983917, lon: 23.72936, locationName: 'Athens', onboarded: true, injected: '<script>' }],
        blobs: [{ id: 'b-html', mime: 'text/html', file: 'b1' }, { id: 'b-img', mime: 'image/webp', file: 'b2' }],
      })),
      b1: strToU8('<script>alert(1)</script>'),
      b2: new Uint8Array([1, 2, 3]),
    }
    await importBackup(new Blob([zip(files) as BlobPart]))
    expect((await db.outfits.toArray()).map((o) => o.id)).toEqual(['o-ok'])
    expect(await db.moments.count()).toBe(0)
    expect(await db.wearEntries.count()).toBe(0)
    expect(await db.preferences.count()).toBe(0)
    expect((await db.blobs.toArray()).map((b) => b.id)).toEqual(['b-img'])
    const settings = (await db.settings.get('settings'))! as unknown as Record<string, unknown>
    expect(settings.washDefaults).toEqual(expect.objectContaining({ 'dress-shirt': 1 }))
    expect(settings.washReturnDays).toBe(3)
    expect(settings.lat).toBe(37.98)
    expect(settings.lon).toBe(23.73)
    expect(settings.onboarded).toBe(true)
    expect(settings.injected).toBeUndefined()
  })

  it('a position that is not a number is dropped, not stored as text', async () => {
    const { zipSync: zip } = await import('fflate')
    const json = { app: 'groomingflow', version: 2, exportedAt: '2026-12-09T10:00:00Z', items: [], outfits: [], moments: [], wearEntries: [], occasions: [], preferences: [], blobs: [],
      settings: [{ id: 'settings', lat: 'x', lon: 23.7, lastBackupAt: 5, persistGranted: 'yes' }] }
    await importBackup(new Blob([zip({ 'data.json': strToU8(JSON.stringify(json)) }) as BlobPart]))
    const settings = (await db.settings.get('settings'))! as unknown as Record<string, unknown>
    expect(settings.lat).toBeNull()
    expect(settings.lon).toBe(23.7)
    expect(settings.lastBackupAt).toBeNull()
    expect(settings.persistGranted).toBeNull()
  })
})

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

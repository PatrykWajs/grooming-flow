import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { loadEngineData } from '../engine/testing/loadData'
import { db } from './db'
import { allClean, buildItem, returnFromWash, userEditItem } from './items'

const data = loadEngineData()

describe('user edits', () => {
  beforeEach(async () => {
    await db.delete()
    await db.open()
  })

  it('derived fields follow each type change; only the fields the user set stay set (QA review 2026-12-08)', async () => {
    const shirt = buildItem(data.taxonomy, { category: 'tops', subcategory: 'dress-shirt', colourPrimary: 'white', pattern: 'solid', material: 'cotton' })
    await db.items.put(shirt)
    await userEditItem(shirt.id, { subcategory: 'polo', category: 'tops' }, { warmth: 1, formality: 3 })
    await userEditItem(shirt.id, { subcategory: 'overcoat', category: 'outerwear' }, { warmth: 4, formality: 4 })
    const item = (await db.items.get(shirt.id))!
    expect(item.warmth).toBe(4)
    expect(item.formality).toBe(4)
    expect(item.userEdited).toContain('subcategory')
    expect(item.userEdited).not.toContain('warmth')
    expect(item.userEdited).not.toContain('formality')
  })
})

describe('laundry returns by itself (QA 2026-12-09)', () => {
  beforeEach(async () => {
    await db.delete()
    await db.open()
  })

  it('an item comes back after the set number of days; "All clean" brings back everything at once', async () => {
    const shirt = buildItem(data.taxonomy, { category: 'tops', subcategory: 'dress-shirt', colourPrimary: 'white', pattern: 'solid', material: 'cotton' })
    const polo = buildItem(data.taxonomy, { category: 'tops', subcategory: 'polo', colourPrimary: 'navy', pattern: 'solid', material: 'cotton' })
    await db.items.bulkPut([
      { ...shirt, status: 'wash', wearsSinceWash: 1, washedAt: '2026-12-01' },
      { ...polo, status: 'wash', wearsSinceWash: 1, washedAt: '2026-12-08' },
    ])
    expect(await returnFromWash('2026-12-03', 3)).toBe(0)
    expect(await returnFromWash('2026-12-04', 3)).toBe(1)
    const back = (await db.items.get(shirt.id))!
    expect(back.status).toBe('active')
    expect(back.wearsSinceWash).toBe(0)
    expect(back.washedAt).toBeNull()
    expect((await db.items.get(polo.id))!.status).toBe('wash')
    await allClean()
    expect((await db.items.get(polo.id))!.status).toBe('active')
  })

  it('an item in the wash with no date gets one and comes back later, not at once', async () => {
    const tee = buildItem(data.taxonomy, { category: 'tops', subcategory: 't-shirt', colourPrimary: 'white', pattern: 'solid', material: 'cotton' })
    await db.items.put({ ...tee, status: 'wash' })
    expect(await returnFromWash('2026-12-09', 3)).toBe(0)
    expect((await db.items.get(tee.id))!.washedAt).toBe('2026-12-09')
    expect(await returnFromWash('2026-12-12', 3)).toBe(1)
  })
})

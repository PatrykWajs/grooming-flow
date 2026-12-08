import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { loadEngineData } from '../engine/testing/loadData'
import { db } from './db'
import { buildItem, userEditItem } from './items'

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

import type { Taxonomy } from '../engine/taxonomy'
import { defaultsFor, roleOf, seasonsForWarmth } from '../engine/taxonomy'
import type { EngineItem, Material, Pattern } from '../engine/types'
import { db, newId, today, type ItemRecord } from './db'

export interface NewItemInput {
  category: ItemRecord['category']
  subcategory: string
  colourPrimary: string
  colourSecondary?: string | null
  pattern: Pattern
  material: Material
  warmth?: number
  formality?: number
  brand?: string
  notes?: string
  photoBlobId?: string | null
  thumbBlobId?: string | null
  phash?: string | null
  embedding?: number[] | null
  userEdited?: string[]
  favourite?: boolean
  setId?: string | null
}

export function buildItem(taxonomy: Taxonomy, input: NewItemInput): ItemRecord {
  const defaults = defaultsFor(taxonomy, input.subcategory, input.material)
  const warmth = input.warmth ?? defaults.warmth
  return {
    id: newId(),
    category: input.category,
    subcategory: input.subcategory,
    colourPrimary: input.colourPrimary,
    colourSecondary: input.colourSecondary ?? null,
    pattern: input.pattern,
    material: input.material,
    warmth,
    formality: input.formality ?? defaults.formality,
    seasons: seasonsForWarmth(warmth),
    status: 'active',
    favourite: input.favourite ?? false,
    brand: input.brand ?? '',
    notes: input.notes ?? '',
    photoBlobId: input.photoBlobId ?? null,
    thumbBlobId: input.thumbBlobId ?? null,
    phash: input.phash ?? null,
    embedding: input.embedding ?? null,
    userEdited: input.userEdited ?? [],
    setId: input.setId ?? null,
    addedAt: today(),
    wearCount: 0,
    lastWorn: null,
    eligibleDays: 0,
    wearsSinceWash: 0,
    wearMore: 1,
  }
}

export function toEngineItem(record: ItemRecord, taxonomy: Taxonomy): EngineItem {
  return {
    id: record.id,
    category: record.category,
    subcategory: record.subcategory,
    role: roleOf(taxonomy, record.subcategory),
    colourPrimary: record.colourPrimary,
    colourSecondary: record.colourSecondary,
    pattern: record.pattern,
    material: record.material,
    // A value that is not a number (an edited backup) falls back to the type's default.
    warmth: Number.isFinite(record.warmth) ? record.warmth : defaultsFor(taxonomy, record.subcategory, record.material).warmth,
    formality: Number.isFinite(record.formality) ? record.formality : defaultsFor(taxonomy, record.subcategory, record.material).formality,
    seasons: Array.isArray(record.seasons) ? record.seasons : [],
    status: record.status,
    favourite: record.favourite,
    setId: record.setId,
    wearCount: record.wearCount,
    lastWorn: record.lastWorn,
    eligibleDays: record.eligibleDays,
    addedAt: record.addedAt,
    wearMore: record.wearMore,
  }
}

export async function saveItems(records: ItemRecord[]): Promise<void> {
  await db.items.bulkPut(records)
}

/**
 * Apply a user edit: the field is remembered as user-set, so a later
 * re-classification never overwrites it. `derived` fields (a new type's warmth
 * and formality) are written without that mark, so the next type change can
 * set them again.
 */
export async function userEditItem(id: string, patch: Partial<ItemRecord>, derived: Partial<ItemRecord> = {}): Promise<void> {
  await db.transaction('rw', db.items, async () => {
    const item = await db.items.get(id)
    if (!item) return
    const edited = new Set(item.userEdited)
    for (const key of Object.keys(patch)) edited.add(key)
    await db.items.put({ ...item, ...derived, ...patch, userEdited: [...edited] })
  })
}

/** Apply model predictions without touching user-set fields. */
export function mergePrediction(item: ItemRecord, prediction: Partial<ItemRecord>): ItemRecord {
  const next = { ...item }
  for (const [key, value] of Object.entries(prediction)) {
    if (item.userEdited.includes(key)) continue
    ;(next as unknown as Record<string, unknown>)[key] = value
  }
  return next
}

export async function setStatus(id: string, status: ItemRecord['status']): Promise<void> {
  if (status === 'active') await db.items.update(id, { status, wearsSinceWash: 0, washedAt: null })
  else if (status === 'wash') await db.items.update(id, { status, washedAt: today() })
  else await db.items.update(id, { status })
}

/** "All clean": every item in the wash comes back at once. */
export async function allClean(): Promise<void> {
  await db.transaction('rw', db.items, async () => {
    const inWash = await db.items.where('status').equals('wash').toArray()
    for (const item of inWash) await db.items.update(item.id, { status: 'active', wearsSinceWash: 0, washedAt: null })
  })
}

/**
 * Laundry without a tap: items that went to the wash `days` or more days before
 * `date` come back clean. An item in the wash with no date (older data, or set by
 * hand before 2026-12-09) gets today's date, so it comes back `days` later.
 * Returns how many came back. Called when Today loads, never inside a live query.
 */
export async function returnFromWash(date: string, days: number): Promise<number> {
  return db.transaction('rw', db.items, async () => {
    const inWash = await db.items.where('status').equals('wash').toArray()
    let back = 0
    for (const item of inWash) {
      if (!item.washedAt) {
        await db.items.update(item.id, { washedAt: date })
        continue
      }
      if (daysBetween(item.washedAt, date) >= days) {
        await db.items.update(item.id, { status: 'active', wearsSinceWash: 0, washedAt: null })
        back++
      }
    }
    return back
  })
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10)) - Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10))) / 86400000)
}

export async function deleteItem(id: string): Promise<void> {
  await db.transaction('rw', [db.items, db.blobs, db.outfits, db.moments], async () => {
    const item = await db.items.get(id)
    if (!item) return
    if (item.photoBlobId) await db.blobs.delete(item.photoBlobId)
    if (item.thumbBlobId) await db.blobs.delete(item.thumbBlobId)
    await db.items.delete(id)
    // Planned outfits (not yet worn) that hold the item go too, so "Coming days" and
    // Today never show a piece that no longer exists; worn history stays as it was.
    const moments = await db.moments.filter((m) => !m.confirmedOutfitId && !!m.plannedOutfitId).toArray()
    for (const m of moments) {
      const outfit = await db.outfits.get(m.plannedOutfitId as string)
      if (!outfit || !outfit.itemIds.includes(id)) continue
      await db.outfits.delete(outfit.id)
      await db.moments.update(m.id, { plannedOutfitId: null })
    }
  })
}

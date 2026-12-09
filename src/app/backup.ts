/**
 * Backup: one zip with the records as JSON and every photo blob. Restore
 * merges by id, so a backup can be imported on another device without
 * collisions. Uses fflate (store-only for images, they are already compressed).
 */
import { strFromU8, strToU8, unzip, zip, type Unzipped, type Zippable } from 'fflate'
import { db, DEFAULT_SETTINGS, momentFromDayPlan, nowIso, updateSettings, type BlobRecord, type LegacyDayPlanRecord, type MomentRecord } from '../data/db'

/** 1: one `dayPlans` row per date. 2: `moments` (several outfits per day). A v1 file still restores. */
export const BACKUP_VERSION = 2
const APP = 'groomingflow'

interface BackupData {
  app: typeof APP
  version: number
  exportedAt: string
  items: unknown[]
  outfits: unknown[]
  moments?: MomentRecord[]
  /** v1 files only. */
  dayPlans?: LegacyDayPlanRecord[]
  wearEntries: unknown[]
  occasions: unknown[]
  settings: unknown[]
  preferences: unknown[]
  blobs: { id: string; mime: string; file: string }[]
}

function extensionFor(mime: string): string {
  if (mime.includes('webp')) return 'webp'
  if (mime.includes('png')) return 'png'
  if (mime.includes('jpeg') || mime.includes('jpg')) return 'jpg'
  return 'bin'
}

export async function exportBackup(): Promise<{ blob: Blob; filename: string; items: number }> {
  const [items, outfits, moments, wearEntries, occasions, settings, preferences, blobs] = await Promise.all([
    db.items.toArray(),
    db.outfits.toArray(),
    db.moments.toArray(),
    db.wearEntries.toArray(),
    db.occasions.toArray(),
    db.settings.toArray(),
    db.preferences.toArray(),
    db.blobs.toArray(),
  ])
  const files: Zippable = {}
  const blobIndex: BackupData['blobs'] = []
  for (const b of blobs) {
    const file = `blobs/${b.id}.${extensionFor(b.mime)}`
    files[file] = [new Uint8Array(await b.bytes.arrayBuffer()), { level: 0 }]
    blobIndex.push({ id: b.id, mime: b.mime, file })
  }
  const data: BackupData = { app: APP, version: BACKUP_VERSION, exportedAt: nowIso(), items, outfits, moments, wearEntries, occasions, settings, preferences, blobs: blobIndex }
  files['data.json'] = [strToU8(JSON.stringify(data)), { level: 6 }]
  const zipped = await new Promise<Uint8Array>((resolve, reject) => zip(files, (err, out) => (err ? reject(err) : resolve(out))))
  const date = new Date().toISOString().slice(0, 10)
  await updateSettings({ lastBackupAt: nowIso(), itemsSinceBackup: 0 })
  return { blob: new Blob([zipped as BlobPart], { type: 'application/zip' }), filename: `groomingflow-backup-${date}.zip`, items: items.length }
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}

/** Restore errors the screens translate: the file is not a backup, or it comes from a newer app. */
export const BACKUP_INVALID = 'BACKUP_INVALID'
export const BACKUP_NEWER = 'BACKUP_NEWER'

const ITEM_STATUSES = ['active', 'wash', 'stored', 'retired']
const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0
const withId = <T,>(rows: unknown): T[] => (Array.isArray(rows) ? rows.filter((r): r is T => !!r && typeof r === 'object' && isText((r as { id?: unknown }).id)) : [])

/** An item record the app can show: the text fields it needs, numbers where numbers belong. Others are skipped. */
function cleanItem(raw: Record<string, unknown>): Record<string, unknown> | null {
  if (!isText(raw.id) || !isText(raw.category) || !isText(raw.subcategory) || !isText(raw.colourPrimary)) return null
  const n = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)
  return {
    ...raw,
    status: ITEM_STATUSES.includes(raw.status as string) ? raw.status : 'active',
    pattern: isText(raw.pattern) ? raw.pattern : 'solid',
    material: isText(raw.material) ? raw.material : 'cotton',
    userEdited: Array.isArray(raw.userEdited) ? raw.userEdited : [],
    seasons: Array.isArray(raw.seasons) ? raw.seasons : [],
    wearCount: n(raw.wearCount, 0),
    eligibleDays: n(raw.eligibleDays, 0),
    wearsSinceWash: n(raw.wearsSinceWash, 0),
    wearMore: n(raw.wearMore, 0),
    lastWorn: isText(raw.lastWorn) ? raw.lastWorn : null,
    addedAt: isText(raw.addedAt) ? raw.addedAt : nowIso().slice(0, 10),
  }
}

/** Same type as the default (arrays as arrays, null where the default may be null). */
function sameShape(value: unknown, fallback: unknown): boolean {
  if (fallback === null) return value === null || ['string', 'number', 'boolean'].includes(typeof value)
  if (Array.isArray(fallback)) return Array.isArray(value)
  if (typeof fallback === 'object') return !!value && typeof value === 'object' && !Array.isArray(value)
  return typeof value === typeof fallback && (typeof value !== 'number' || Number.isFinite(value))
}

/** A settings row keeps only keys the app knows, in the type the app expects (washDefaults: null broke every check-in). */
function cleanSettings(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { id: 'settings' }
  for (const [key, fallback] of Object.entries(DEFAULT_SETTINGS)) {
    if (key === 'id' || !(key in raw)) continue
    if (sameShape(raw[key], fallback)) out[key] = raw[key]
  }
  // A position is a number or nothing, kept to two decimals (about 1 km), as the app stores it.
  for (const key of ['lat', 'lon'] as const) {
    if (!(key in out)) continue
    out[key] = typeof out[key] === 'number' && Number.isFinite(out[key]) ? roundCoord(out[key] as number) : null
  }
  for (const key of ['lastBackupAt', 'persistGranted'] as const) {
    if (key in out && out[key] !== null && typeof out[key] !== (key === 'lastBackupAt' ? 'string' : 'boolean')) delete out[key]
  }
  return out
}

/** Latitude and longitude to two decimals (about 1 km): enough for the weather, no more. */
export function roundCoord(value: number): number {
  return Math.round(value * 100) / 100
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const IMAGE_TYPES = ['image/webp', 'image/jpeg', 'image/png']

export async function importBackup(file: Blob): Promise<{ items: number; days: number }> {
  let data: BackupData
  let unzipped: Unzipped
  try {
    const bytes = new Uint8Array(await file.arrayBuffer())
    unzipped = await new Promise<Unzipped>((resolve, reject) => unzip(bytes, (err, out) => (err ? reject(err) : resolve(out))))
    const dataFile = unzipped['data.json']
    if (!dataFile) throw new Error(BACKUP_INVALID)
    data = JSON.parse(strFromU8(dataFile)) as BackupData
  } catch {
    throw new Error(BACKUP_INVALID)
  }
  if (!data || data.app !== APP || !Array.isArray(data.items)) throw new Error(BACKUP_INVALID)
  if (data.version > BACKUP_VERSION) throw new Error(BACKUP_NEWER)
  const items = data.items.map((r) => cleanItem(r as Record<string, unknown>)).filter((r): r is Record<string, unknown> => r !== null)
  const blobRecords: BlobRecord[] = []
  // Photos only: a blob of another type (an HTML page, a script) is never stored.
  for (const b of withId<{ id: string; file: string; mime: string }>(data.blobs).filter((x) => IMAGE_TYPES.includes(x.mime))) {
    const content = unzipped[b.file]
    if (!content) continue
    blobRecords.push({ id: b.id, mime: b.mime, bytes: new Blob([content as BlobPart], { type: b.mime }) })
  }
  const moments: MomentRecord[] = (Array.isArray(data.moments) ? withId<MomentRecord>(data.moments) : withId<LegacyDayPlanRecord>(data.dayPlans).map(momentFromDayPlan)).filter(
    (m) => isText(m.date) && isText(m.occasionId),
  )
  // Rows the screens read without a check: an outfit with no item list made Today throw.
  const outfits = withId<Record<string, unknown>>(data.outfits).filter((o) => Array.isArray(o.itemIds) && o.itemIds.every(isText) && isRecord(o.slots))
  const wearEntries = withId<Record<string, unknown>>(data.wearEntries).filter((e) => isText(e.itemId) && isText(e.date) && isText(e.outfitId))
  const preferences = withId<Record<string, unknown>>(data.preferences).filter((p) => isText(p.type))
  await db.transaction('rw', [db.items, db.outfits, db.moments, db.wearEntries, db.occasions, db.settings, db.preferences, db.blobs], async () => {
    await db.blobs.bulkPut(blobRecords)
    await db.items.bulkPut(items as never[])
    await db.outfits.bulkPut(outfits as never[])
    await db.moments.bulkPut(moments)
    await db.wearEntries.bulkPut(wearEntries as never[])
    await db.occasions.bulkPut(withId(data.occasions) as never[])
    await db.preferences.bulkPut(preferences as never[])
    const settings = withId<Record<string, unknown>>(data.settings).find((s) => s.id === 'settings')
    if (settings) {
      const current = (await db.settings.get('settings')) ?? DEFAULT_SETTINGS
      await db.settings.put({ ...current, ...cleanSettings(settings), id: 'settings' } as never)
    }
    // The wear history wins over the stored counters: a restore merges histories,
    // so an older file reset the counters while the wears stayed (QA 2026-12-09).
    const entries = await db.wearEntries.toArray()
    const dates = new Map<string, Set<string>>()
    for (const e of entries) {
      const set = dates.get(e.itemId) ?? new Set<string>()
      set.add(e.date)
      dates.set(e.itemId, set)
    }
    const all = await db.items.toArray()
    await db.items.bulkPut(
      all.map((item) => {
        const worn = [...(dates.get(item.id) ?? [])].sort()
        const last = worn.length ? worn[worn.length - 1] : null
        return { ...item, wearCount: Math.max(item.wearCount, worn.length), lastWorn: last && (!item.lastWorn || last > item.lastWorn) ? last : item.lastWorn }
      }),
    )
  })
  return { items: items.length, days: new Set(moments.map((m) => m.date)).size }
}

export async function deleteEverything(): Promise<void> {
  await db.delete()
  await db.open()
}

export async function storageEstimate(): Promise<{ usedMB: number; quotaMB: number } | null> {
  try {
    const e = await navigator.storage.estimate()
    return { usedMB: Math.round((e.usage ?? 0) / 1048576), quotaMB: Math.round((e.quota ?? 0) / 1048576) }
  } catch {
    return null
  }
}

export async function clearModelCache(): Promise<number> {
  if (!('caches' in globalThis)) return 0
  let cleared = 0
  for (const key of await caches.keys()) {
    if (/transformers|onnx|huggingface/i.test(key)) {
      await caches.delete(key)
      cleared++
    }
  }
  return cleared
}

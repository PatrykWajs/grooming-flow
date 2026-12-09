/**
 * Findings of the 2026-12-08 QA review (Fable), each as a regression test:
 * no outfit for a starter wardrobe on cold days, "needs a suit" with a suit
 * owned, rain with no fallback, a dead swap, accessories without their garment,
 * no coat when the only coat is casual, a hoodie at the gym in summer.
 */
import { describe, expect, it } from 'vitest'
import { emptySignals, makeContext } from './context'
import { makeFixtureWardrobe } from './fixtures'
import { recommend } from './recommend'
import { defaultsFor, findSubcategory, seasonsForWarmth } from './taxonomy'
import { loadEngineData } from './testing/loadData'
import type { BandId, EngineItem, Material, WeatherWindow } from './types'
import { estimatedWindow } from './weather'

const data = loadEngineData()
const occasion = (id: string) => data.occasions.occasions.find((o) => o.id === id)!
const BANDS: [BandId, number][] = [['heatwave', 37], ['hot', 31], ['warm', 26], ['mild', 20], ['cool', 14], ['cold', 6]]

let n = 0
function item(subcategory: string, colour: string, material: Material = 'cotton'): EngineItem {
  const found = findSubcategory(data.taxonomy, subcategory)!
  const d = defaultsFor(data.taxonomy, subcategory, material)
  n++
  return {
    id: `${subcategory}:${colour}:${material}#${n}`,
    category: found.category.id,
    subcategory,
    role: d.role,
    colourPrimary: colour,
    colourSecondary: null,
    pattern: 'solid',
    material,
    warmth: d.warmth,
    formality: d.formality,
    seasons: seasonsForWarmth(d.warmth),
    status: 'active',
    favourite: false,
    setId: null,
    wearCount: 0,
    lastWorn: null,
    eligibleDays: 0,
    addedAt: '2026-11-01',
  }
}
const wx = (band: BandId, temp: number, rain = false): WeatherWindow => estimatedWindow(band, temp, rain)
const run = (items: EngineItem[], occasionId: string, weather: WeatherWindow, signals = emptySignals()) =>
  recommend(makeContext('2026-12-08', items, weather, occasion(occasionId), { signals }), data)
const find = (items: EngineItem[], id: string) => items.find((i) => i.id === id)!

describe('QA review 2026-12-08', () => {
  it('a starter wardrobe dresses a cold day: the T-shirt goes under the knit and the coat', () => {
    const starter = [
      item('t-shirt', 'white'), item('t-shirt', 'black'), item('polo', 'navy'), item('hoodie', 'grey'),
      item('sweater', 'navy', 'knit'), item('jeans', 'denim', 'denim'), item('sneakers', 'white', 'leather'), item('puffer', 'black', 'synthetic'),
    ]
    for (const id of ['casual', 'bar', 'travel']) {
      const result = run(starter, id, wx('cold', 5))
      expect(result.outfits.length, id).toBeGreaterThan(0)
      for (const outfit of result.outfits) {
        // Never a T-shirt alone in the cold: a layer or a coat goes over it.
        expect(outfit.slots.layer || outfit.slots.outer, id).toBeTruthy()
      }
    }
  })

  it('an owned suit is worn to a formal event in every band, rain or not', () => {
    for (const material of ['wool', 'cotton', 'linen'] as Material[]) {
      const items = [
        item('dress-shirt', 'white'), item('suit-jacket', 'navy', material), item('suit-trousers', 'navy', material),
        item('derbies-oxfords', 'black', 'leather'), item('leather-dress', 'black', 'leather'), item('tie', 'burgundy', 'other'), item('overcoat', 'charcoal', 'wool'),
      ]
      for (const [band, temp] of BANDS) {
        for (const rain of [false, true]) {
          const result = run(items, 'formal', wx(band, temp, rain))
          const where = `${material} ${band}${rain ? '+rain' : ''}`
          expect(result.reason?.key, where).toBeUndefined()
          expect(find(items, result.outfits[0].slots.outer).subcategory, where).toBe('suit-jacket')
          expect(find(items, result.outfits[0].slots.bottoms).subcategory, where).toBe('suit-trousers')
        }
      }
    }
  })

  it('rain rules give way when nothing else is owned, and say so', () => {
    const light = [item('t-shirt', 'navy'), item('casual-shirt', 'white'), item('chinos', 'beige'), item('chinos', 'cream'), item('sneakers', 'white', 'leather'), item('bomber', 'navy', 'synthetic')]
    const a = run(light, 'casual', wx('mild', 20, true))
    expect(a.outfits.length).toBeGreaterThan(0)
    expect(a.outfits[0].reasons.map((r) => r.key)).toContain('reason.rainBottomsRelaxed')

    const suede = [item('t-shirt', 'navy'), item('jeans', 'denim', 'denim'), item('sneakers', 'white', 'canvas'), item('chukka-boots', 'tan', 'suede'), item('bomber', 'navy', 'synthetic')]
    const b = run(suede, 'casual', wx('mild', 20, true))
    expect(b.outfits.length).toBeGreaterThan(0)
    expect(b.outfits[0].reasons.map((r) => r.key)).toContain('reason.rainShoesRelaxed')
  })

  it('the canvas rain rule applies to shoes only: a canvas jacket is worn in the rain', () => {
    const items = [item('t-shirt', 'navy'), item('jeans', 'denim', 'denim'), item('chelsea-boots', 'brown', 'leather'), item('field-jacket', 'olive', 'canvas'), item('sweater', 'grey', 'knit')]
    const result = run(items, 'casual', wx('cool', 14, true))
    expect(result.outfits.some((o) => o.slots.outer === items[3].id)).toBe(true)
  })

  it('swap finds an alternative for every piece of a formal outfit with a tie', () => {
    const items = [
      item('dress-shirt', 'white'), item('dress-shirt', 'light-blue'), item('suit-jacket', 'navy', 'wool'), item('suit-trousers', 'navy', 'wool'),
      item('derbies-oxfords', 'black', 'leather'), item('derbies-oxfords', 'brown', 'leather'), item('leather-dress', 'black', 'leather'), item('leather-dress', 'brown', 'leather'),
      item('tie', 'burgundy', 'other'), item('tie', 'navy', 'other'),
    ]
    const weather = wx('mild', 20)
    const outfit = run(items, 'formal', weather).outfits[0]
    for (const slot of ['base', 'shoes', 'tie']) {
      const signals = emptySignals()
      signals.locked = new Set(Object.entries(outfit.slots).filter(([s]) => s !== slot).map(([, id]) => id))
      signals.excluded = new Set([outfit.slots[slot]])
      const swapped = run(items, 'formal', weather, signals)
      expect(swapped.outfits.length, slot).toBeGreaterThan(0)
      expect(swapped.outfits[0].slots[slot], slot).not.toBe(outfit.slots[slot])
    }
  })

  it('a pocket square only in a tailored jacket, a tie only with a shirt, no sunglasses in rain', () => {
    const wardrobe = makeFixtureWardrobe(data.taxonomy, 120)
    const byId = new Map(wardrobe.map((i) => [i.id, i]))
    for (const o of data.occasions.occasions) {
      for (const [band, temp] of BANDS) {
        for (const rain of [false, true]) {
          for (const outfit of run(wardrobe, o.id, wx(band, temp, rain)).outfits) {
            const items = outfit.itemIds.map((id) => byId.get(id)!)
            const has = (sub: string) => items.some((i) => i.subcategory === sub)
            const where = `${o.id} ${band}${rain ? '+rain' : ''}`
            if (has('pocket-square')) expect(has('blazer') || has('suit-jacket'), where).toBe(true)
            if (has('tie')) expect(has('dress-shirt') || has('casual-shirt'), where).toBe(true)
            if (rain) expect(has('sunglasses'), where).toBe(false)
          }
        }
      }
    }
    // The direct case: a polo, a pocket square, a tie and sunglasses on a sunny, rainy office day.
    const small = [
      item('polo', 'navy'), item('chinos', 'beige'), item('derbies-oxfords', 'black', 'leather'), item('leather-dress', 'black', 'leather'),
      item('pocket-square', 'white', 'other'), item('tie', 'burgundy', 'other'), item('sunglasses', 'black', 'other'),
    ]
    for (const rain of [false, true]) {
      const weather = { ...wx('hot', 31, rain), flags: [...wx('hot', 31, rain).flags, 'sun' as const], uvMax: 8 }
      for (const outfit of run(small, 'office', weather).outfits) {
        expect(outfit.itemIds).not.toContain(small[4].id)
        expect(outfit.itemIds).not.toContain(small[5].id)
        if (rain) expect(outfit.itemIds).not.toContain(small[6].id)
      }
    }
  })

  it('a cold office day takes the only coat even when it is a puffer', () => {
    const items = [
      item('dress-shirt', 'white'), item('dress-shirt', 'light-blue'), item('sweater', 'navy', 'knit'), item('dress-trousers', 'grey', 'wool'),
      item('derbies-oxfords', 'black', 'leather'), item('leather-dress', 'black', 'leather'), item('puffer', 'black', 'synthetic'),
    ]
    const result = run(items, 'office', wx('cold', 5))
    expect(result.outfits[0].slots.outer).toBe(items[6].id)
    expect(result.outfits[0].reasons.map((r) => r.key)).toContain('reason.anyCoat')
  })

  it('the gym takes a T-shirt on warm days and indoor gym shoes in cold rain', () => {
    const items = [item('t-shirt', 'white'), item('hoodie', 'black'), item('joggers', 'black'), item('athletic', 'grey', 'synthetic')]
    expect(find(items, run(items, 'gym', wx('warm', 26)).outfits[0].slots.base).subcategory).toBe('t-shirt')
    const rainy = run(items, 'gym', wx('cold', 6, true))
    expect(rainy.outfits[0].slots.shoes).toBe(items[3].id)
    expect(rainy.outfits[0].reasons.map((r) => r.key)).not.toContain('reason.noWaterproofShoes')
  })
})

describe('QA 2026-12-09', () => {
  it('a cold day takes the winter coat over a blazer', () => {
    const items = [
      item('dress-shirt', 'white'), item('sweater', 'navy', 'knit'), item('dress-trousers', 'grey', 'wool'),
      item('derbies-oxfords', 'black', 'leather'), item('leather-dress', 'black', 'leather'),
      item('blazer', 'navy', 'wool'), item('overcoat', 'charcoal', 'wool'),
    ]
    const result = run(items, 'office', wx('cold', 4))
    expect(find(items, result.outfits[0].slots.outer).subcategory).toBe('overcoat')
  })

  it('a tie only under a blazer or a suit jacket', () => {
    const items = [item('dress-shirt', 'white'), item('chinos', 'navy'), item('loafers', 'brown', 'leather'), item('leather-dress', 'brown', 'leather'), item('tie', 'burgundy', 'other')]
    for (const occasion of ['office', 'evening', 'date']) {
      for (const outfit of run(items, occasion, wx('warm', 26)).outfits) expect(outfit.itemIds, occasion).not.toContain(items[4].id)
    }
  })

  it('a smart meeting on a warm day wears its blazer; a hot day adds no false "no matching coat" note', () => {
    const items = [
      item('dress-shirt', 'white'), item('dress-trousers', 'grey', 'wool'), item('derbies-oxfords', 'brown', 'leather'),
      item('leather-dress', 'brown', 'leather'), item('blazer', 'navy', 'linen'),
    ]
    const warm = run(items, 'smart', wx('warm', 26))
    expect(warm.outfits[0].slots.outer).toBe(items[4].id)
    const hotItems = [...items.filter((i) => i.subcategory !== 'dress-trousers'), item('chinos', 'beige')]
    const hot = run(hotItems, 'smart', wx('hot', 31))
    expect(hot.outfits[0].reasons.map((r) => r.key)).not.toContain('reason.slotRelaxed')
  })
})

describe('QA 2026-12-09, second pass', () => {
  it('a smart meeting on a warm day with only a wool blazer: no outfit note about a missing jacket', () => {
    const items = [item('dress-shirt', 'white'), item('chinos', 'beige'), item('derbies-oxfords', 'brown', 'leather'), item('leather-dress', 'brown', 'leather'), item('blazer', 'navy', 'wool')]
    const r = run(items, 'smart', wx('warm', 26))
    expect(r.outfits.length).toBeGreaterThan(0)
    expect(r.outfits[0].reasons.map((x) => x.key)).not.toContain('reason.slotRelaxed')
  })

  it('a smart meeting on a cold day keeps its jacket even when a warm overcoat is owned', () => {
    const items = [
      item('dress-shirt', 'white'), item('sweater', 'navy', 'knit'), item('dress-trousers', 'grey', 'wool'),
      item('derbies-oxfords', 'black', 'leather'), item('leather-dress', 'black', 'leather'),
      item('blazer', 'navy', 'wool'), item('overcoat', 'charcoal', 'wool'),
    ]
    const r = run(items, 'smart', wx('cold', 4))
    expect(['blazer', 'overcoat']).toContain(find(items, r.outfits[0].slots.outer).subcategory)
    expect(r.outfits[0].reasons.map((x) => x.key)).not.toContain('reason.slotRelaxed')
  })
})

describe('linked suit trousers on a rainy meeting day (QA 2026-12-09, the "9 of 14 planned" cause)', () => {
  it('a 14-day smart-meeting plan over cold rain, mild, warm, hot and cool rain leaves no day empty (124-item QA wardrobe)', async () => {
    const { readFileSync } = await import('node:fs')
    const { planSequence } = await import('./plan')
    const { DEFAULT_SETTINGS } = await import('./context')
    const raw = JSON.parse(readFileSync(new URL('./testing/qa-wardrobe-124.json', import.meta.url), 'utf8')) as EngineItem[]
    const items = raw.map((r) => ({ ...r, role: findSubcategory(data.taxonomy, r.subcategory)!.sub.role })) as EngineItem[]
    const occasionSmart = occasion('smart')
    const profile = (d: number): [BandId, number, boolean] => (d <= 2 ? ['cool', 14, false] : d <= 4 ? ['cold', 7, true] : d <= 7 ? ['mild', 20, false] : d <= 10 ? ['warm', 26, false] : d <= 13 ? ['hot', 31, false] : ['cool', 13, true])
    const steps = Array.from({ length: 14 }, (_, i) => {
      const [band, temp, rain] = profile(i + 1)
      return { key: `k${i}`, date: `2026-12-${String(10 + i).padStart(2, '0')}`, occasion: occasionSmart, weather: wx(band, temp, rain) }
    })
    const results = planSequence(steps, items, data, { ...DEFAULT_SETTINGS, seed: 's' }, { events: [], recentOutfits: [] }, { results: 3 })
    expect(results.filter((r) => !r.outfit).map((r) => r.key)).toEqual([])
  })
})

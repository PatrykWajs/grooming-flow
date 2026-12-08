/**
 * The engine's before/after gate (opt-in: runs only when CMP_OUT is set).
 * Writes the first outfit of 300 day × occasion cases (6 weather profiles ×
 * 5 days × 10 occasions) for the fixture wardrobe and for the fixture plus a
 * navy suit and a tie. Run it at the old commit (a `git worktree` with
 * node_modules linked) and now, then compare the two JSON files: the no-outfit
 * count must not rise and the changed cases must be the ones the change targets.
 *
 *   CMP_OUT=/path/after.json npx vitest run src/engine/compare.test.ts
 */
import { it } from 'vitest'
import { writeFileSync } from 'node:fs'
import { makeContext } from './context'
import { makeDay, makeFixtureWardrobe } from './fixtures'
import { recommend } from './recommend'
import { loadEngineData } from './testing/loadData'
import type { EngineItem } from './types'
import { summariseWindow, windowHours } from './weather'

const out = process.env.CMP_OUT

it.runIf(!!out)(
  'writes the 300-case comparison',
  () => {
    const data = loadEngineData()
    const base = makeFixtureWardrobe(data.taxonomy, 120)
    const blazer = base.find((i) => i.subcategory === 'blazer')!
    const trousers = base.find((i) => i.subcategory === 'dress-trousers')!
    const withSuit = [
      ...base,
      { ...blazer, id: 'sj', subcategory: 'suit-jacket', formality: 5, colourPrimary: 'navy', warmth: 3, setId: null },
      { ...trousers, id: 'st', subcategory: 'suit-trousers', formality: 5, colourPrimary: 'navy', warmth: 3, setId: null },
      { ...blazer, id: 'tie', subcategory: 'tie', role: 'accessory', category: 'accessories', formality: 5, colourPrimary: 'burgundy', warmth: 0 },
    ] as EngineItem[]
    const profiles = [{ low: 4, high: 11 }, { low: 10, high: 17 }, { low: 15, high: 23 }, { low: 22, high: 31 }, { low: 27, high: 37 }, { low: 9, high: 14, rain: 70, rainMm: 6 }]
    const result: Record<string, { none: number; cases: Record<string, string> }> = {}
    for (const [name, wardrobe] of [['fixture', base], ['fixture+suit', withSuit]] as const) {
      const cases: Record<string, string> = {}
      let none = 0
      for (const [k, profile] of profiles.entries()) {
        for (let d = 1; d <= 5; d++) {
          for (const occasion of data.occasions.occasions) {
            const date = `2026-0${k + 3}-1${d}`
            const next = `2026-0${k + 3}-1${d + 1}`
            const weather = summariseWindow(windowHours([...makeDay(date, profile), ...makeDay(next, profile)], date, occasion.window), data.weatherRules)
            const r = recommend(makeContext(date, wardrobe, weather, occasion), data)
            const o = r.outfits[0]
            if (!o) none++
            const key = `${occasion.id}|${weather.band}${weather.flags.includes('rain') ? '+rain' : ''}|${date}`
            cases[key] = o
              ? `${Object.entries(o.slots).sort().map(([s, id]) => `${s}=${id}`).join(' ')} {${o.reasons.slice(1).map((x) => x.key.replace('reason.', '')).join(',')}}`
              : `NONE ${r.reason?.key}`
          }
        }
      }
      result[name] = { none, cases }
    }
    writeFileSync(out!, JSON.stringify(result, null, 1))
  },
  60000,
)

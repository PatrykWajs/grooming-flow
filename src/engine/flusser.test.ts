/**
 * R58-R73 from Alan Flusser, "Dressing the Man" (2002), cited as Fl pNNN (PDF page).
 * The pair channel keeps only the best rule per item pair, so a new rule can be
 * masked by an older, higher one, and it averages the pairs, so an approval scored
 * below the outfit's other pairs lowers the outfit (every new approval is 0.9).
 * Each test proves the rule moves the ranking the way the book says: the outfit it
 * favours gains on the alternative, against the same data with the pair rule at
 * neutral 0.5 (any other rule type: removed).
 */
import { describe, expect, it } from 'vitest'
import { singleItemStyle, styleScore, type StyleRules } from './rules'
import { defaultsFor, findSubcategory, seasonsForWarmth } from './taxonomy'
import { loadEngineData } from './testing/loadData'
import type { EngineItem, Material, Pattern } from './types'

const data = loadEngineData()
let n = 0
function item(subcategory: string, colour: string, material: Material = 'cotton', pattern: Pattern = 'solid'): EngineItem {
  const found = findSubcategory(data.taxonomy, subcategory)!
  const d = defaultsFor(data.taxonomy, subcategory, material)
  n++
  return {
    id: `${subcategory}-${colour}-${n}`, category: found.category.id, subcategory, role: d.role, colourPrimary: colour, colourSecondary: null,
    pattern, material, warmth: d.warmth, formality: d.formality, seasons: seasonsForWarmth(d.warmth), status: 'active', favourite: false,
    setId: null, wearCount: 0, lastWorn: null, eligibleDays: 0, addedAt: '2026-11-01',
  }
}
const without = (id: string): StyleRules => ({ ...data.rules, rules: data.rules.rules.filter((r) => r.id !== id) })
/** The baseline for a test: a pair rule at neutral 0.5 (so masking would show as no change), any other rule removed. */
const baseline = (id: string): StyleRules => {
  const rule = data.rules.rules.find((r) => r.id === id)
  if (rule?.type !== 'pair') return without(id)
  return { ...data.rules, rules: data.rules.rules.map((r) => (r.id === id ? { ...r, score: 0.5 } : r)) }
}
const score = (items: EngineItem[], rules: StyleRules, occasion: string) => styleScore(items, rules, data.palette, occasion).total

interface Case { id: string; favoured: EngineItem[]; alternative: EngineItem[]; occasion?: string }
const cases: Case[] = [
  { id: 'R58', favoured: [item('suit-jacket', 'navy', 'wool'), item('dress-shirt', 'white'), item('pocket-square', 'white', 'other')], alternative: [item('suit-jacket', 'navy', 'wool'), item('dress-shirt', 'white')] },
  // A whole suit outfit: where every scored pair is already 0.9 one more 0.9 pair cannot move the mean.
  { id: 'R59', favoured: [item('suit-jacket', 'navy', 'wool'), item('suit-trousers', 'navy', 'wool'), item('tie', 'red', 'other'), item('derbies-oxfords', 'black', 'leather')], alternative: [item('suit-jacket', 'navy', 'wool'), item('suit-trousers', 'navy', 'wool'), item('tie', 'red', 'other'), item('loafers', 'black', 'leather')] },
  { id: 'R60', favoured: [item('suit-jacket', 'navy', 'wool'), item('suit-trousers', 'navy', 'wool')], alternative: [item('suit-jacket', 'purple', 'wool'), item('suit-trousers', 'purple', 'wool')] },
  { id: 'R61', favoured: [item('suit-jacket', 'grey', 'wool'), item('tie', 'pink', 'other')], alternative: [item('suit-jacket', 'navy', 'wool'), item('tie', 'pink', 'other')] },
  { id: 'R62', favoured: [item('suit-jacket', 'navy', 'wool'), item('tie', 'red', 'other')], alternative: [item('suit-jacket', 'navy', 'wool'), item('tie', 'yellow', 'other')] },
  { id: 'R63', favoured: [item('blazer', 'navy', 'wool'), item('chinos', 'white')], alternative: [item('blazer', 'grey', 'wool'), item('chinos', 'white')] },
  { id: 'R64', favoured: [item('blazer', 'olive', 'wool'), item('chinos', 'grey')], alternative: [item('blazer', 'olive', 'wool'), item('chinos', 'beige')] },
  { id: 'R65', favoured: [item('blazer', 'navy', 'wool'), item('jeans', 'denim', 'denim')], alternative: [item('blazer', 'olive', 'wool'), item('jeans', 'denim', 'denim')] },
  { id: 'R66', favoured: [item('blazer', 'brown', 'wool', 'check'), item('chinos', 'beige')], alternative: [item('blazer', 'brown', 'wool', 'check'), item('chinos', 'beige', 'cotton', 'check')] },
  { id: 'R67a', favoured: [item('blazer', 'brown', 'wool'), item('dress-trousers', 'olive', 'wool')], alternative: [item('blazer', 'brown', 'wool'), item('chinos', 'olive')] },
  { id: 'R67b', favoured: [item('blazer', 'navy', 'wool'), item('polo', 'white')], alternative: [item('blazer', 'navy', 'wool'), item('henley', 'white')] },
  { id: 'R68a', favoured: [item('sweater', 'navy', 'knit'), item('casual-shirt', 'white')], alternative: [item('sweater', 'navy', 'knit'), item('t-shirt', 'white')] },
  { id: 'R68b', favoured: [item('casual-shirt', 'light-blue', 'cotton', 'check'), item('chinos', 'olive')], alternative: [item('casual-shirt', 'light-blue', 'cotton', 'check'), item('chinos', 'olive', 'cotton', 'check')] },
  { id: 'R69a', favoured: [item('polo', 'navy'), item('dress-trousers', 'olive', 'wool')], alternative: [item('polo', 'navy'), item('jeans', 'black', 'denim')] },
  { id: 'R69b', favoured: [item('polo', 'white'), item('chinos', 'navy')], alternative: [item('t-shirt', 'white'), item('chinos', 'navy')], occasion: 'office' },
  { id: 'R70', favoured: [item('dress-trousers', 'grey', 'wool'), item('leather-dress', 'dark-brown', 'leather')], alternative: [item('dress-trousers', 'grey', 'wool'), item('leather-dress', 'tan', 'leather')] },
  { id: 'R71a', favoured: [item('tie', 'navy', 'other'), item('dress-shirt', 'white', 'cotton', 'stripe')], alternative: [item('tie', 'navy', 'other', 'stripe'), item('dress-shirt', 'white', 'cotton', 'stripe')] },
  { id: 'R71b', favoured: [item('tie', 'green', 'other', 'check'), item('dress-shirt', 'white', 'cotton', 'stripe')], alternative: [item('tie', 'green', 'other', 'print'), item('dress-shirt', 'white', 'cotton', 'stripe')] },
  { id: 'R72', favoured: [item('dress-shirt', 'light-blue')], alternative: [item('dress-shirt', 'yellow')] },
  { id: 'R73', favoured: [item('derbies-oxfords', 'black', 'leather')], alternative: [item('derbies-oxfords', 'brown', 'leather')], occasion: 'formal' },
]

describe('rules from Dressing the Man (R58-R73)', () => {
  for (const c of cases) {
    it(`${c.id} moves the ranking the book's way`, () => {
      const occasion = c.occasion ?? 'smart'
      const withRule = score(c.favoured, data.rules, occasion) - score(c.alternative, data.rules, occasion)
      const withoutRule = score(c.favoured, baseline(c.id), occasion) - score(c.alternative, baseline(c.id), occasion)
      expect(withRule, c.id).toBeGreaterThan(withoutRule)
    })
  }

  it('the office-only and formal-only rules leave other occasions alone', () => {
    const tee = [item('t-shirt', 'white'), item('chinos', 'navy')]
    expect(score(tee, data.rules, 'casual')).toBe(score(tee, without('R69b'), 'casual'))
    const brown = [item('derbies-oxfords', 'brown', 'leather')]
    expect(score(brown, data.rules, 'office')).toBe(score(brown, without('R73'), 'office'))
  })

  it('an avoid rule always pre-ranks its item below an item with no rule (a 0.6 avoid used to lift T-shirts at the office)', () => {
    const tee = item('t-shirt', 'white')
    const shirt = item('casual-shirt', 'white')
    expect(singleItemStyle(tee, data.rules, data.palette, 'office')).toBeLessThan(singleItemStyle(shirt, data.rules, data.palette, 'office'))
  })

  it('every new rule cites a page of the book', () => {
    const ids = ['R58', 'R59', 'R60', 'R61', 'R62', 'R63', 'R64', 'R65', 'R66', 'R67a', 'R67b', 'R68a', 'R68b', 'R69a', 'R69b', 'R70', 'R71a', 'R71b', 'R72', 'R73']
    for (const id of ids) expect(data.rules.rules.find((r) => r.id === id)?.slide, id).toMatch(/^Fl p\d{3}/)
  })
})

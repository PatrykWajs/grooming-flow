import { rotationScores } from './fairness'
import { isDark, isLight, type Palette } from './palette'
import { checkHardRules, effectiveFormality, matches, mean, singleItemStyle, styleScore, type StyleRules } from './rules'
import { materialRainExcluded, type Taxonomy } from './taxonomy'
import { resolveTemplate, type TemplatesFile } from './templates'
import type {
  EngineItem,
  Occasion,
  OutfitProposal,
  Reason,
  RecommendContext,
  RecommendResult,
  Role,
  ScoreBreakdown,
  SlotTemplate,
  WeatherWindow,
} from './types'
import { allowedWarmth, type WeatherRules } from './weather'

export interface OccasionsFile {
  version: number
  occasions: Occasion[]
  weekdayDefaults: Record<string, string>
}

export interface EngineData {
  taxonomy: Taxonomy
  palette: Palette
  rules: StyleRules
  weatherRules: WeatherRules
  templates: TemplatesFile
  occasions: OccasionsFile
}

export interface RecommendOptions {
  beamWidth?: number
  perSlot?: number
  results?: number
}

/** Weights of the final ranking (the brief: style 40, rotation 35, recency 15, signals 10). */
export const WEIGHTS = { style: 0.4, rotation: 0.35, recency: 0.15, signals: 0.1 }

const SLOT_ORDER = ['bottoms', 'shoes', 'belt', 'base', 'layer', 'outer', 'tie', 'accessories']
const COLD_ACCESSORIES = ['beanie', 'scarf', 'gloves']
const NO_RELAX: ReadonlySet<string> = new Set()

/** FNV-1a hash → [0, 1); deterministic tie-breaks seeded by the date. */
export function seededNoise(seed: string, id: string): number {
  let h = 0x811c9dc5
  const s = `${seed}|${id}`
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return (h % 100000) / 100000
}

function occasionRule<T>(occasion: Occasion, key: string): T | undefined {
  return occasion.rules[key] as T | undefined
}

function windowLengthHours(occasion: Occasion): number {
  const [s, e] = occasion.window.map((t) => {
    const [h, m] = t.split(':').map(Number)
    return h + (m ?? 0) / 60
  })
  return e > s ? e - s : 24 - s + e
}

/**
 * The day's slot template: the band's slots with the occasion's overrides and
 * the weather's hard changes (no layers in a heatwave; a water-resistant coat
 * and waterproof shoes when it rains in the cool and cold bands).
 */
export function dayTemplate(weather: WeatherWindow, occasion: Occasion, data: EngineData): SlotTemplate[] {
  let template = resolveTemplate(data.templates, weather.band, occasion.id)
  if (weather.band === 'heatwave') template = template.filter((s) => s.id !== 'layer' && s.id !== 'outer')
  // An occasion that requires a suit keeps its jacket slot in every band (the
  // hot and heatwave templates have no outer slot).
  if (occasionRule<boolean>(occasion, 'requireSuit') && !template.some((s) => s.id === 'outer')) {
    const accept = (data.templates.occasions[occasion.id]?.outerAccept as string[] | undefined) ?? ['suit-jacket']
    template.splice(template.findIndex((s) => s.id === 'bottoms'), 0, { id: 'outer', accept: [...accept], required: true })
  }
  // A smart meeting keeps an optional jacket slot on warm and hot days (those templates
  // have no outer slot, so a linen blazer was never offered); recommend() makes it
  // required on a warm day when a jacket the weather allows is owned.
  const outerAccept = data.templates.occasions[occasion.id]?.outerAccept as string[] | undefined
  if (outerAccept && (weather.band === 'warm' || weather.band === 'hot') && !template.some((s) => s.id === 'outer')) {
    template.splice(template.findIndex((s) => s.id === 'bottoms'), 0, { id: 'outer', accept: [...outerAccept], required: false })
  }
  const rain = weather.flags.includes('rain')
  // A formal event keeps its suit jacket and dress shoes in the rain.
  if (rain && !occasionRule<boolean>(occasion, 'requireSuit') && (weather.band === 'cool' || weather.band === 'cold')) {
    const outer = template.find((s) => s.id === 'outer')
    if (outer) {
      const waterResistant = data.weatherRules.sets.waterResistantOuter
      outer.required = true
      outer.accept = weather.band === 'cold' ? [...waterResistant, 'overcoat'] : waterResistant
    }
    // Boots only for occasions that go outdoors (gym and home have no coat slot).
    if (weather.band === 'cold' && outer) {
      const shoes = template.find((s) => s.id === 'shoes')
      if (shoes) shoes.accept = data.weatherRules.sets.boots
    }
  }
  return template
}

/**
 * Hard eligibility of one item for a day: status, a slot in the day's
 * template, warmth band, formality range, rain exclusions, occasion rules.
 * Also used to count eligible days.
 */
export function isEligible(
  item: EngineItem,
  weather: WeatherWindow,
  occasion: Occasion,
  settings: Pick<RecommendContext['settings'], 'sneakersAtWork' | 'allowSuedeInRain'>,
  data: EngineData,
  template: SlotTemplate[] = dayTemplate(weather, occasion, data),
  relax: ReadonlySet<string> = NO_RELAX,
): boolean {
  if (item.status !== 'active') return false
  if (!template.some((slot) => slotAccepts(slot, item))) return false
  const [, maxWarmth] = allowedWarmth(weather.band, data.weatherRules, weather.flags)
  const heatwave = weather.band === 'heatwave'
  const noWarmthCheck = item.role === 'belt' || item.role === 'accessory'
  const hotBand = heatwave || weather.band === 'hot'
  // A required suit is worn in any weather (the outfit check skips its warmth
  // range too); its dress shirt is worn in a heatwave.
  const requireSuit = !!occasionRule<boolean>(occasion, 'requireSuit')
  const suitPiece = requireSuit && ['suit-jacket', 'suit-trousers'].includes(item.subcategory)
  const suitShirt = requireSuit && item.subcategory === 'dress-shirt'
  if (hotBand && item.role === 'shoes') {
    // Loafers and leather shoes are summer shoes (taxonomy warmth 3); only boots sit out the heat.
    if (data.weatherRules.sets.boots.includes(item.subcategory) || item.warmth > 3) return false
  } else if (!noWarmthCheck && !suitPiece) {
    // Per item only the extremes are excluded (a shirt is worn under a knit
    // and a coat in January); the outfit's insulation is checked as a whole,
    // see outfitInsulation().
    const bandWarmth = data.weatherRules.bandWarmth[weather.band]
    if (heatwave) {
      if (item.warmth > (item.role === 'bottoms' || item.role === 'shoes' || suitShirt ? 2 : 1)) return false
    } else {
      if (item.warmth > maxWarmth) return false
      // Summer bottoms and shoes sit out cool and cold days; a T-shirt or a polo
      // is still worn under a knit or a coat (the outfit's insulation decides).
      if (item.warmth === 1 && bandWarmth >= 4 && (item.role === 'bottoms' || item.role === 'shoes')) return false
      if (item.role === 'outer' && item.warmth < bandWarmth - 2) return false
    }
  }
  const formality = effectiveFormality(item, data.rules, data.palette)
  const [fMin, fMax] = occasion.formality
  // 'coat': on a cool or cold day with no coat of the occasion's formality, any coat.
  const anyCoat = relax.has('coat') && item.role === 'outer'
  if ((formality < fMin - 1 || formality > fMax + 1) && !anyCoat) return false

  if (weather.flags.includes('rain') && !relax.has(`rain:${item.role}`)) {
    // Suede stays in on rain days; canvas only on the feet (a canvas jacket is fine).
    const rainMaterial = materialRainExcluded(data.taxonomy, item.material) && (item.role === 'shoes' || item.material === 'suede')
    if (rainMaterial && !(settings.allowSuedeInRain && item.material === 'suede')) return false
    if (item.subcategory === 'espadrilles') return false
    if (item.role === 'bottoms' && isLight(data.palette, item.colourPrimary)) return false
  }

  if (occasionRule<boolean>(occasion, 'noShorts') && item.subcategory === 'shorts') return false
  if (occasionRule<boolean>(occasion, 'noAthleticShoes') && item.subcategory === 'athletic') return false
  if (item.subcategory === 'sneakers') {
    if (occasionRule<boolean>(occasion, 'noSneakers')) return false
    if (occasionRule<string>(occasion, 'sneakersSetting') === 'sneakersAtWork' && !settings.sneakersAtWork) return false
  }
  if (occasionRule<boolean>(occasion, 'noCaps') && item.subcategory === 'cap') return false
  if (occasionRule<boolean>(occasion, 'leatherShoes') && item.role === 'shoes' && !['leather', 'suede'].includes(item.material)) return false

  // Weather-gated accessories.
  if (item.subcategory === 'sunglasses') {
    const daytime = occasion.window[0] < '19:00'
    if (!daytime || weather.flags.includes('overcast') || weather.flags.includes('rain') || (weather.uvMax < 3 && !weather.flags.includes('sun'))) return false
  }
  if (COLD_ACCESSORIES.includes(item.subcategory) && !['cool', 'cold'].includes(weather.band)) return false

  // Single-item style rules bound to occasions (e.g. tracksuits only for gym/home).
  for (const rule of data.rules.rules) {
    if (rule.type === 'occasion' && matches(rule.a, item, data.palette) && !rule.allowed.includes(occasion.id)) return false
  }
  return true
}

/**
 * How warm an outfit dresses: the heaviest top layer plus half a step per
 * extra layer. Compared with the band's warmth (1 summer .. 5 deep winter).
 */
export function outfitInsulation(items: EngineItem[]): number {
  const layers = items.filter((i) => i.role === 'base' || i.role === 'layer' || i.role === 'outer')
  if (layers.length === 0) return 0
  return Math.max(...layers.map((i) => i.warmth)) + 0.5 * (layers.length - 1)
}

export function weatherSoft(item: EngineItem, weather: WeatherWindow, occasion: Occasion, data: EngineData): number {
  const sets = data.weatherRules.sets
  const palette = data.palette
  let score = 0
  const flags = weather.flags
  if (weather.band === 'heatwave' || weather.band === 'hot') {
    if (isLight(palette, item.colourPrimary) && item.role !== 'shoes') score += 0.1
    if (item.material === 'linen') score += 0.15
    if (item.material === 'cotton') score += 0.05
    // R57 (G2 p11): polyester suits hot days less; gym wear is exempt.
    if (item.material === 'synthetic' && occasion.id !== 'gym' && (item.role === 'base' || item.role === 'layer' || item.role === 'bottoms')) score -= 0.1
    if (item.subcategory === 'sunglasses') score += 0.1
    if (flags.includes('sun') && item.colourPrimary === 'black' && (item.role === 'base' || item.role === 'layer')) score -= 0.15
  }
  if (flags.includes('rain')) {
    if (sets.boots.includes(item.subcategory)) score += 0.15
    if (item.role === 'bottoms' && isDark(palette, item.colourPrimary)) score += 0.1
  }
  if (flags.includes('humidity')) {
    if (item.material === 'linen') score += 0.15
    if (item.material === 'cotton') score += 0.1
    if (item.material === 'knit') score += 0.05
    if (item.material === 'synthetic') score -= 0.15
    if (item.material === 'leather' && item.role === 'outer') score -= 0.15
    if (item.role === 'layer') score -= 0.1
  }
  if (flags.includes('sun')) {
    if (item.subcategory === 'sunglasses') score += 0.1
    if (sets.hats.includes(item.subcategory)) score += 0.1
  }
  if (flags.includes('wind')) {
    if (item.role === 'outer' && sets.windproofOuter.includes(item.subcategory)) score += 0.15
    if (sets.loose.includes(item.subcategory)) score -= 0.15
    if (item.material === 'linen' && item.role === 'base') score -= 0.1
  }
  if (flags.includes('spread') && windowLengthHours(occasion) >= 8 && sets.removableLayer.includes(item.subcategory)) score += 0.15
  if (item.role === 'layer') score += weather.band === 'cool' || weather.band === 'cold' ? 0.1 : weather.band === 'mild' ? 0.05 : 0
  // A real winter coat on a cold day.
  if (weather.band === 'cold' && item.role === 'outer' && item.warmth >= data.weatherRules.bandWarmth.cold) score += 0.1
  if (occasionRule<boolean>(occasion, 'darkPalette') && item.role !== 'belt') {
    if (isDark(palette, item.colourPrimary)) score += 0.05
    else if (isLight(palette, item.colourPrimary) && item.role !== 'base') score -= 0.05
  }
  if (occasionRule<boolean>(occasion, 'comfortableShoes') && item.role === 'shoes' && ['sneakers', 'loafers', 'chelsea-boots', 'chukka-boots'].includes(item.subcategory)) score += 0.05
  if (occasionRule<boolean>(occasion, 'layersPreferred') && item.role === 'layer') score += 0.05
  return score
}

function recencyScore(item: EngineItem, ctx: RecommendContext): number {
  const daysAgo = ctx.wornRecently.get(item.id)
  if (daysAgo === undefined) return 1
  const base = daysAgo <= 1 ? 0.1 : daysAgo <= 2 ? 0.4 : 1
  if (item.role === 'shoes' || item.role === 'outer') return Math.max(0.6, base)
  return base
}

function signalScore(item: EngineItem, ctx: RecommendContext): number {
  let s = 0.5
  if (item.favourite) s += occasionRule<boolean>(ctx.occasion, 'favouritesBoost') ? 0.5 : 0.25
  if (ctx.signals.liked.has(item.id)) s += 0.2
  if (ctx.signals.disliked.has(item.id)) s -= 0.4
  return Math.min(1, Math.max(0, s))
}

interface Candidate {
  item: EngineItem
  rotation: number
  recency: number
  signals: number
  weather: number
  single: number
  noise: number
}

interface BeamState {
  slots: Record<string, string>
  items: EngineItem[]
  score: ScoreBreakdown
}

function pairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`
}

function expandSlots(template: SlotTemplate[]): SlotTemplate[] {
  const out: SlotTemplate[] = []
  for (const slot of template) {
    if (slot.id === 'accessories') {
      const n = slot.max ?? 2
      for (let i = 1; i <= n; i++) out.push({ id: `accessory-${i}`, accept: slot.accept, required: false })
    } else out.push(slot)
  }
  return out.sort((a, b) => orderOf(a.id) - orderOf(b.id))
}

function orderOf(slotId: string): number {
  const base = slotId.startsWith('accessory-') ? 'accessories' : slotId
  const index = SLOT_ORDER.indexOf(base)
  return (index === -1 ? SLOT_ORDER.length : index) * 10 + (slotId.startsWith('accessory-') ? Number(slotId.split('-')[1]) : 0)
}

function slotAccepts(slot: SlotTemplate, item: EngineItem): boolean {
  return slot.accept.includes(item.role) || slot.accept.includes(item.subcategory)
}

function scoreState(items: EngineItem[], candidates: Map<string, Candidate>, ctx: RecommendContext, data: EngineData): ScoreBreakdown {
  const cs = items.map((i) => candidates.get(i.id)!)
  const style = styleScore(items, data.rules, data.palette, ctx.occasion.id).total
  // Fairness adds up per item instead of averaging away: each item moves the
  // outfit by (score - 0.5) / 4, so one over-worn piece costs as much as a
  // clear style difference, and two cost twice as much.
  const rotation = Math.min(1, Math.max(0, 0.5 + cs.reduce((a, c) => a + (c.rotation - 0.5), 0) / 4))
  const recency = mean(cs.map((c) => c.recency))
  const signals = mean(cs.map((c) => c.signals))
  const weather = mean(cs.map((c) => c.weather))
  let total = WEIGHTS.style * style + WEIGHTS.rotation * rotation + WEIGHTS.recency * recency + WEIGHTS.signals * signals + weather
  // A suit worn as the set it is gets a small bonus.
  const sets = new Map<string, number>()
  for (const i of items) if (i.setId) sets.set(i.setId, (sets.get(i.setId) ?? 0) + 1)
  for (const n of sets.values()) if (n >= 2) total += 0.05
  // Steer the beam towards the occasion's formality range (the final check is hard).
  const f = meanFormality(items, data)
  const [fMin, fMax] = ctx.occasion.formality
  const distance = f < fMin ? fMin - f : f > fMax ? f - fMax : 0
  total -= 0.3 * distance
  // Dress for the band: the closer the outfit's insulation to the band's warmth, the better.
  // On cold days one step warmer costs nothing (a shirt, a knit and a blazer matched
  // the cold band exactly and beat every winter coat). Not on cool days: there the
  // heavier knit pushed lighter layers out of the rotation.
  const insulation = outfitInsulation(items)
  const bandWarmth = data.weatherRules.bandWarmth[ctx.weather.band]
  const gap = ctx.weather.band === 'cold' && insulation > bandWarmth ? Math.max(0, insulation - bandWarmth - 1) : Math.abs(insulation - bandWarmth)
  total += Math.max(-0.1, 0.1 - 0.05 * gap)
  return { style, rotation, recency, signals, weather, total }
}

function meanFormality(items: EngineItem[], data: EngineData): number {
  const main = items.filter((i) => i.role !== 'accessory' && i.role !== 'belt')
  const scoped = main.length ? main : items
  return mean(scoped.map((i) => effectiveFormality(i, data.rules, data.palette)))
}

function sameOutfit(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  const set = new Set(a)
  return b.every((id) => set.has(id))
}

/**
 * The engine: filter → template → score → assemble (beam search) → explain.
 * Pure: same context, same result.
 */
export function recommend(ctx: RecommendContext, data: EngineData, options: RecommendOptions = {}): RecommendResult {
  const first = recommendOnce(ctx, data, options)
  // No complete outfit although every slot has candidates: the 12-wide beam can drop
  // all complete outfits when history shifts the scores (a 14-day plan left rainy
  // meeting days empty). Search once more, wider; only the rare failing day pays.
  if (first.outfits.length === 0 && first.reason?.key === 'reason.noCombination') {
    for (const width of [48, 160]) {
      const wider = recommendOnce(ctx, data, { ...options, beamWidth: width, perSlot: Math.max(options.perSlot ?? 8, 16) })
      if (wider.outfits.length > 0) return wider
    }
  }
  return first
}

function recommendOnce(ctx: RecommendContext, data: EngineData, options: RecommendOptions = {}): RecommendResult {
  const beamWidth = options.beamWidth ?? 12
  const perSlot = options.perSlot ?? 8
  const results = options.results ?? 6
  const { weather, occasion, settings, signals } = ctx

  // 1. Filter. Fairness peers are the items eligible today, by role.
  const template = dayTemplate(weather, occasion, data)
  const relaxed: Reason[] = []
  for (const slot of template) {
    const restricted = (slot.id === 'outer' && !slot.accept.includes('outer')) || (slot.id === 'shoes' && !slot.accept.includes('shoes'))
    // Only a required slot is widened; an optional one may simply stay empty.
    if (!restricted || !slot.required) continue
    // Widen a rain-restricted slot when no eligible item can fill it (e.g. every boot is suede).
    const anyFits = ctx.items.some((i) => !signals.excluded.has(i.id) && slotAccepts(slot, i) && isEligible(i, weather, occasion, settings, data, template))
    if (anyFits) continue
    slot.accept = [slot.id]
    const rainy = weather.flags.includes('rain')
    relaxed.push(rainy ? { key: slot.id === 'outer' ? 'reason.noWaterproofOuter' : 'reason.noWaterproofShoes' } : { key: 'reason.slotRelaxed', params: { slot: slot.id } })
  }
  // Rain rules give way when they would leave no bottoms or no shoes at all
  // (only light trousers, only suede or canvas shoes).
  const relax = new Set<string>()
  const usable = ctx.items.filter((i) => !signals.excluded.has(i.id))
  if (weather.flags.includes('rain')) {
    for (const role of ['bottoms', 'shoes']) {
      const pool = usable.filter((i) => i.role === role)
      if (pool.some((i) => isEligible(i, weather, occasion, settings, data, template, relax))) continue
      if (!pool.some((i) => isEligible(i, weather, occasion, settings, data, template, new Set([...relax, `rain:${role}`])))) continue
      relax.add(`rain:${role}`)
      relaxed.push({ key: role === 'shoes' ? 'reason.rainShoesRelaxed' : 'reason.rainBottomsRelaxed' })
    }
  }
  // Cool and cold days: when no coat of the occasion's formality is owned, the
  // warmth wins (a puffer over the office shirt rather than no coat at all).
  const outerSlot = template.find((s) => s.id === 'outer')
  if (outerSlot && (weather.band === 'cool' || weather.band === 'cold') && !occasionRule<boolean>(occasion, 'requireSuit')) {
    const coats = usable.filter((i) => i.role === 'outer')
    if (!coats.some((i) => slotAccepts(outerSlot, i) && isEligible(i, weather, occasion, settings, data, template, relax))) {
      const wider: SlotTemplate = { ...outerSlot, accept: ['outer'] }
      const withWider = template.map((s) => (s === outerSlot ? wider : s))
      if (coats.some((i) => isEligible(i, weather, occasion, settings, data, withWider, new Set([...relax, 'coat'])))) {
        outerSlot.accept = ['outer']
        relax.add('coat')
        const widened = relaxed.findIndex((r) => r.key === 'reason.slotRelaxed' && r.params?.slot === 'outer')
        if (widened !== -1) relaxed.splice(widened, 1)
        relaxed.push({ key: 'reason.anyCoat' })
      }
    }
  }
  let eligible = usable.filter((i) => isEligible(i, weather, occasion, settings, data, template, relax))
  // A cold day: when a winter coat (as warm as the cold band itself) can be worn, a
  // lighter jacket does not take the one coat slot (a wool blazer, warmth 4, and its
  // style pairs outscored every overcoat). Without such a coat nothing changes.
  if (weather.band === 'cold' && !occasionRule<boolean>(occasion, 'requireSuit')) {
    const coatSlot = template.find((s) => s.id === 'outer')
    const winter = data.weatherRules.bandWarmth.cold
    // Only for a slot that takes any coat: at a smart meeting the jacket is the point.
    if (coatSlot && coatSlot.accept.includes('outer') && eligible.some((i) => i.role === 'outer' && i.warmth >= winter && slotAccepts(coatSlot, i))) {
      eligible = eligible.filter((i) => i.role !== 'outer' || i.warmth >= winter)
    }
  }
  // The coat taken for warmth stays out of the outfit's formality checks.
  const coatExempt: ReadonlySet<string> = relax.has('coat') ? new Set(eligible.filter((i) => i.role === 'outer').map((i) => i.id)) : NO_RELAX
  const rotation = rotationScores(eligible, settings, ctx.date)
  const candidates = new Map<string, Candidate>()
  for (const item of eligible) {
    const rot = rotation.get(item.id)?.score ?? 0.5
    const rec = recencyScore(item, ctx)
    const sig = signalScore(item, ctx)
    const wea = weatherSoft(item, weather, occasion, data)
    const sty = singleItemStyle(item, data.rules, data.palette, occasion.id)
    const single = WEIGHTS.style * sty + WEIGHTS.rotation * rot + WEIGHTS.recency * rec + WEIGHTS.signals * sig + wea
    candidates.set(item.id, { item, rotation: rot, recency: rec, signals: sig, weather: wea, single, noise: seededNoise(settings.seed, item.id) })
  }

  // A smart meeting on a warm day wears its jacket when one can be worn (an optional
  // slot stays empty otherwise: one more item lowers the mean of the style scores).
  const warmJacket = template.find((s) => s.id === 'outer')
  if (warmJacket && !warmJacket.required && weather.band === 'warm' && data.templates.occasions[occasion.id]?.outerAccept && eligible.some((i) => slotAccepts(warmJacket, i))) {
    warmJacket.required = true
  }

  // 2. Slots (accessories expanded to two optional slots). A tie slot is filled
  // whenever the wardrobe holds an eligible tie (an optional slot stayed empty:
  // one more item lowers the mean of the style scores).
  const tieSlot = template.find((s) => s.id === 'tie')
  if (tieSlot && eligible.some((i) => slotAccepts(tieSlot, i))) tieSlot.required = true
  const slots = expandSlots(template)

  // A suit's own trousers: pieces linked by setId, or, when the app has no link
  // (simple mode sets none), suit trousers of the jacket's colour.
  const suitTrousersFor = (jacket: EngineItem): EngineItem[] =>
    eligible.filter(
      (i) => i.subcategory === 'suit-trousers' && (jacket.setId ? i.setId === jacket.setId : !i.setId && i.colourPrimary === jacket.colourPrimary),
    )

  const suitJacketFits = (jacket: EngineItem, outfit: EngineItem[]): boolean => {
    const bottoms = outfit.find((i) => i.role === 'bottoms')
    if (!bottoms) return true
    const own = suitTrousersFor(jacket)
    if (own.length) return own.some((i) => i.id === bottoms.id)
    if (bottoms.subcategory !== 'suit-trousers') return true
    return jacket.setId ? bottoms.setId === jacket.setId : !bottoms.setId && bottoms.colourPrimary === jacket.colourPrimary
  }

  const outerSlotNow = slots.find((x) => x.id === 'outer')
  const linkedJacketFits = (trousers: EngineItem): boolean =>
    !!outerSlotNow && eligible.some((i) => i.setId === trousers.setId && i.subcategory === 'suit-jacket' && slotAccepts(outerSlotNow, i))
  const outerFitsLinkedTrousers = (outer: EngineItem, outfit: EngineItem[]): boolean => {
    const trousers = outfit.find((i) => i.subcategory === 'suit-trousers' && i.setId)
    return !trousers || outer.setId === trousers.setId
  }

  // 3. Candidates per slot, pre-ranked by their single-item score.
  // Each locked item holds one slot (a locked tie or accessory was forced into
  // the tie slot and both accessory slots at once, which left no outfit).
  const lockedItems = ctx.items.filter((i) => signals.locked.has(i.id))
  const lockedBySlot = new Map<string, EngineItem>()
  for (const slot of slots) {
    const free = lockedItems.find((i) => slotAccepts(slot, i) && candidates.has(i.id) && ![...lockedBySlot.values()].includes(i))
    if (free) lockedBySlot.set(slot.id, free)
  }
  const slotCandidates = new Map<string, Candidate[]>()
  for (const slot of slots) {
    const locked = lockedBySlot.get(slot.id)
    let list = eligible.filter((i) => slotAccepts(slot, i)).map((i) => candidates.get(i.id)!)
    if (locked) list = [candidates.get(locked.id)!]
    list.sort((a, b) => b.single - a.single || a.noise - b.noise)
    slotCandidates.set(slot.id, list.slice(0, locked ? 1 : perSlot + (slot.id === 'accessory-1' || slot.id === 'accessory-2' ? 2 : 0)))
  }

  // 4. Beam search over slots.
  const relaxedSlots = new Set<string>()
  const extend = (states: BeamState[], slot: SlotTemplate, choices: Candidate[], keepEmpty: boolean): BeamState[] => {
    const next: BeamState[] = []
    for (const state of states) {
      if (keepEmpty) next.push(state)
      for (const candidate of choices) {
        const item = candidate.item
        if (state.items.some((i) => i.id === item.id)) continue
        if (state.items.some((i) => signals.neverTogether.has(pairKey(i.id, item.id)))) continue
        if (slot.id.startsWith('accessory-') && state.items.some((i) => i.role === 'accessory' && i.subcategory === item.subcategory)) continue
        if (!accessoryFits(item, state.items)) continue
        // A suit jacket only over its own trousers (bottoms fill before the jacket): checked here,
        // not only at the end, or dead states can fill the beam and leave no complete outfit.
        if (item.subcategory === 'suit-jacket' && !suitJacketFits(item, state.items)) continue
        // Linked suit trousers only when their own jacket can take the coat slot today, and
        // then the coat slot takes only that jacket (on a rainy meeting day the slot takes
        // rain coats only, every outfit with linked suit trousers died at the end, and
        // they had filled the beam: a 14-day plan left two days empty).
        if (item.subcategory === 'suit-trousers' && item.setId && !linkedJacketFits(item)) continue
        if (item.role === 'outer' && !outerFitsLinkedTrousers(item, state.items)) continue
        const items = [...state.items, item]
        if (!checkHardRules(items, data.rules, data.palette, occasion.id, false, coatExempt).ok) continue
        next.push({ slots: { ...state.slots, [slot.id]: item.id }, items, score: scoreState(items, candidates, ctx, data) })
      }
    }
    return next
  }
  let beam: BeamState[] = [{ slots: {}, items: [], score: { style: 0, rotation: 0, recency: 0, signals: 0, weather: 0, total: 0 } }]
  for (const [index, slot] of slots.entries()) {
    const choices = slotCandidates.get(slot.id) ?? []
    const lockedHere = lockedBySlot.has(slot.id)
    let next = extend(beam, slot, choices, !slot.required && !lockedHere)
    if (slot.required && next.length === 0) {
      // The pre-ranked candidates were all incompatible with the beam: try every eligible item.
      const all = eligible.filter((i) => slotAccepts(slot, i)).map((i) => candidates.get(i.id)!)
      next = extend(beam, slot, all, false)
      if (next.length === 0) {
        relaxedSlots.add(slot.id)
        relaxed.push({ key: 'reason.slotRelaxed', params: { slot: slot.id } })
        next = beam
      }
    }
    next.sort((a, b) => b.score.total - a.score.total || tieBreak(a, b, candidates))
    const width = index === slots.length - 1 ? Math.max(beamWidth, results * 5) : beamWidth
    beam = dedupe(next).slice(0, width)
  }

  // 5. Completeness and final ranking.
  const requiredSlots = slots.filter((s) => s.required && !relaxedSlots.has(s.id)).map((s) => s.id)
  const [fMin, fMax] = occasion.formality
  const isComplete = (state: BeamState, tolerance: number): boolean => {
    if (!requiredSlots.every((id) => state.slots[id])) return false
    if (!checkHardRules(state.items, data.rules, data.palette, occasion.id, true, coatExempt).ok) return false
    // Suit pieces stay together: linked trousers only with their jacket; an
    // unlinked pair of suit pieces only in the same colour. Unlinked suit
    // trousers also serve as dress trousers.
    const suitTrousers = state.items.find((i) => i.subcategory === 'suit-trousers')
    const suitJacket = state.items.find((i) => i.subcategory === 'suit-jacket')
    if (suitTrousers?.setId && !state.items.some((i) => i.setId === suitTrousers.setId && i.role === 'outer')) return false
    if (suitTrousers && suitJacket && !suitTrousers.setId && !suitJacket.setId && suitTrousers.colourPrimary !== suitJacket.colourPrimary) return false
    const requireSuit = occasionRule<boolean>(occasion, 'requireSuit')
    if (requireSuit && (!suitJacket || state.items.find((i) => i.role === 'outer') !== suitJacket)) return false
    if (suitJacket) {
      // A suit jacket goes with its own trousers when they can be worn today.
      const own = suitTrousersFor(suitJacket)
      if (own.length && !own.some((i) => i.id === state.slots.bottoms)) return false
    }
    const f = meanFormality(state.items.filter((i) => !coatExempt.has(i.id)), data)
    if (f < fMin - tolerance || f > fMax + tolerance) return false
    const insulation = outfitInsulation(state.items)
    const bandWarmth = data.weatherRules.bandWarmth[weather.band]
    // A required suit is worn whatever the weather.
    if (!requireSuit && (insulation < bandWarmth - 2 || insulation > bandWarmth + 2)) return false
    const ids = state.items.map((i) => i.id)
    if (ctx.recentOutfits.some((past) => sameOutfit(past, ids))) return false
    return true
  }
  let finals = beam.filter((state) => isComplete(state, 0.5))
  if (finals.length === 0) {
    finals = beam.filter((state) => isComplete(state, 1))
    if (finals.length) relaxed.push({ key: 'reason.formalityRelaxed' })
  }

  // An outfit needs a top, bottoms and shoes; a relaxed slot without a single
  // candidate means the wardrobe cannot dress this day.
  const CORE = ['base', 'bottoms', 'shoes']
  // "Needs a suit" only when the wardrobe has no suit jacket to wear.
  const noSuit = occasionRule<boolean>(occasion, 'requireSuit') && !usable.some((i) => i.status === 'active' && i.subcategory === 'suit-jacket')
  if (finals.length === 0 && noSuit) return { outfits: [], reason: { key: 'reason.needSuit' } }
  if (eligible.length === 0) return { outfits: [], reason: { key: 'reason.nothingEligible' } }
  if (finals.length === 0) {
    // Name what is really missing: the required slots no eligible item can fill
    // (not the core slots of an outfit that failed for another reason).
    const empty = slots.filter((slot) => slot.required && !eligible.some((i) => slotAccepts(slot, i))).map((slot) => slot.id)
    if (empty.length > 0) return { outfits: [], reason: { key: 'reason.missingSlots', params: { slots: empty.join(',') } } }
    return { outfits: [], reason: { key: 'reason.noCombination' } }
  }
  const missingCore = CORE.filter((s) => slots.some((slot) => slot.id === s) && !finals.some((state) => state.slots[s]))
  if (missingCore.length > 0) return { outfits: [], reason: { key: 'reason.missingSlots', params: { slots: missingCore.join(',') } } }

  // Diversity: alternatives differ from every earlier result in a main slot
  // (top, bottoms or shoes); if that leaves gaps, any different outfit will do.
  const MAIN = ['base', 'bottoms', 'shoes']
  const differsInMain = (a: BeamState, b: BeamState) => MAIN.some((s) => a.slots[s] !== b.slots[s])
  const chosen: BeamState[] = []
  for (const state of finals) {
    if (chosen.length === 0 || chosen.every((c) => differsInMain(c, state))) chosen.push(state)
    if (chosen.length >= results) break
  }
  if (chosen.length < results) {
    for (const state of finals) {
      if (chosen.includes(state)) continue
      if (chosen.some((c) => sameOutfit(c.items.map((i) => i.id), state.items.map((i) => i.id)))) continue
      chosen.push(state)
      if (chosen.length >= results) break
    }
  }

  const outfits: OutfitProposal[] = chosen.map((state) => ({
    slots: state.slots,
    itemIds: state.items.map((i) => i.id),
    score: state.score,
    reasons: explain(state, ctx, rotation, relaxed),
  }))
  return { outfits }
}

/**
 * Accessories that need their garment (the slots fill in SLOT_ORDER, so the top
 * and the jacket are chosen first): a pocket square sits in a tailored jacket,
 * a tie goes with a collared shirt under a blazer or suit jacket.
 */
export function accessoryFits(item: EngineItem, outfit: EngineItem[]): boolean {
  if (item.subcategory === 'pocket-square') return outfit.some((i) => i.subcategory === 'blazer' || i.subcategory === 'suit-jacket')
  if (item.subcategory === 'tie') {
    return outfit.some((i) => i.subcategory === 'dress-shirt' || i.subcategory === 'casual-shirt') && outfit.some((i) => i.subcategory === 'blazer' || i.subcategory === 'suit-jacket')
  }
  return true
}

function tieBreak(a: BeamState, b: BeamState, candidates: Map<string, Candidate>): number {
  const na = mean(a.items.map((i) => candidates.get(i.id)!.noise))
  const nb = mean(b.items.map((i) => candidates.get(i.id)!.noise))
  return na - nb
}

function dedupe(states: BeamState[]): BeamState[] {
  const seen = new Set<string>()
  const out: BeamState[] = []
  for (const s of states) {
    const key = s.items.map((i) => i.id).sort().join('|')
    if (seen.has(key)) continue
    seen.add(key)
    out.push(s)
  }
  return out
}

function explain(
  state: BeamState,
  ctx: RecommendContext,
  rotation: ReturnType<typeof rotationScores>,
  relaxed: Reason[],
): Reason[] {
  const reasons: Reason[] = []
  const w = ctx.weather
  reasons.push({
    key: 'reason.weather',
    params: { band: w.band, min: Math.round(w.apparentMin), max: Math.round(w.apparentMax), rain: Math.round(w.rainProbabilityMax) },
  })
  if (w.flags.includes('rain')) {
    const shoes = state.items.find((i) => i.role === 'shoes')
    const outer = state.items.find((i) => i.role === 'outer')
    reasons.push({ key: 'reason.rain', params: { shoes: shoes?.id ?? '', outer: outer?.id ?? '' } })
  }
  if (w.flags.includes('sun') && state.items.some((i) => i.subcategory === 'sunglasses')) reasons.push({ key: 'reason.sun' })
  if (w.flags.includes('wind') && state.items.some((i) => i.role === 'outer')) reasons.push({ key: 'reason.wind' })
  // The most under-worn item in the outfit, if it has been waiting.
  let best: { item: EngineItem; score: number } | null = null
  for (const item of state.items) {
    const r = rotation.get(item.id)
    if (!r) continue
    if (!best || r.score > best.score) best = { item, score: r.score }
  }
  if (best && best.score > 0.6) {
    const days = best.item.lastWorn ? daysBetween(best.item.lastWorn, ctx.date) : null
    reasons.push({ key: days === null ? 'reason.neverWorn' : 'reason.rotation', params: { item: best.item.id, days: days ?? 0 } })
  }
  const seen = new Set<string>()
  for (const r of relaxed) {
    const key = `${r.key}|${JSON.stringify(r.params ?? {})}`
    if (seen.has(key)) continue
    seen.add(key)
    reasons.push(r)
  }
  return reasons
}

function daysBetween(from: string, to: string): number {
  const a = Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10))
  const b = Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10))
  return Math.round((b - a) / 86400000)
}

/** Roles a slot id maps to (for the UI's swap action). */
export function roleForSlot(slotId: string): Role {
  if (slotId.startsWith('accessory-') || slotId === 'tie') return 'accessory'
  return slotId as Role
}

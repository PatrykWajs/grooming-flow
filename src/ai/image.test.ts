import { describe, expect, it } from 'vitest'
import { loadEngineData } from '../engine/testing/loadData'
import { hexToLab, paletteFor } from './image'

const palette = loadEngineData().palette
const paletteLab = palette.colours.map((c) => ({ id: c.id, lab: hexToLab(c.hex) }))

// Median CIELAB of real product photos (2026-12-08 benchmark, the owner's shopping list).
describe('palette mapping of dark garments', () => {
  it('photographed navy reads as navy, not black', () => {
    expect(paletteFor({ l: 14.9, a: 2.7, b: -9.1 }, paletteLab)).toBe('navy') // navy suit jacket
    expect(paletteFor({ l: 10.3, a: 2.9, b: -8.3 }, paletteLab)).toBe('navy') // navy suit trousers
    expect(paletteFor({ l: 16.8, a: 1.2, b: -4.7 }, paletteLab)).toBe('navy') // navy check blazer
    expect(paletteFor({ l: 11.1, a: 1.8, b: -3.2 }, paletteLab)).toBe('navy') // navy trousers
  })

  it('photographed dark-brown leather reads as dark brown, not charcoal', () => {
    expect(paletteFor({ l: 23.5, a: 4.5, b: 2.6 }, paletteLab)).toBe('dark-brown')
  })

  it('true blacks and greys stay neutral', () => {
    expect(paletteFor({ l: 21.8, a: 0.5, b: 0 }, paletteLab)).toBe('charcoal') // black derby (shine lifts it)
    expect(paletteFor({ l: 8, a: 0.3, b: -0.5 }, paletteLab)).toBe('black')
    expect(paletteFor({ l: 30.2, a: 0, b: 0 }, paletteLab)).toBe('charcoal') // grey blazer in shadow
    expect(paletteFor({ l: 10.8, a: 0.6, b: -2.7 }, paletteLab)).toBe('black') // chroma under 3 stays black
  })

})

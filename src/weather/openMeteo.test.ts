import { afterEach, describe, expect, it, vi } from 'vitest'
import { openMeteo } from './openMeteo'

const answer = (hourly: Record<string, unknown[]>, daily: Record<string, unknown[]> = { time: [] }) =>
  vi.fn(async () => new Response(JSON.stringify({ timezone: 'Europe/Athens', hourly, daily }), { status: 200 }))

describe('Open-Meteo answers (QA 2026-12-09)', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('skips hours and days with no temperature instead of reading them as 0 °C', async () => {
    vi.stubGlobal('fetch', answer(
      { time: ['2026-12-09T10:00', '2026-12-09T11:00'], apparent_temperature: [null, 12] },
      { time: ['2026-12-09', '2026-12-10'], apparent_temperature_max: [14, null], apparent_temperature_min: [8, null] },
    ))
    const f = await openMeteo.fetchForecast(37.98, 23.73, 2)
    expect(f.hourly.map((h) => h.time)).toEqual(['2026-12-09T11:00'])
    expect(f.daily.map((d) => d.date)).toEqual(['2026-12-09'])
  })

  it('an answer with no usable hours is an error, so the cached forecast is kept', async () => {
    vi.stubGlobal('fetch', answer({ time: [], apparent_temperature: [] }))
    await expect(openMeteo.fetchForecast(37.98, 23.73, 2)).rejects.toThrow('empty forecast')
  })
})

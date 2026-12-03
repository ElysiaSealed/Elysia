import { describe, expect, it } from 'vitest'
import { createHyperliquidCandles } from '../src/candles'

const START = 1_796_266_800n // on an hour boundary
const candle = (over: Record<string, unknown> = {}) => ({ t: Number(START) * 1000, T: Number(START) * 1000 + 3_599_999, s: 'HYPE', i: '1h', o: '63.727', c: '64.6', h: '65.0', l: '63.5', v: '1', n: 1, ...over })
const reply = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch

describe('Hyperliquid candle source', () => {
  it('returns the open of the requested candle with 8 decimals', async () => {
    let sent = ''
    const src = createHyperliquidCandles('http://x', (async (_u: unknown, init: { body: string }) => {
      sent = init.body
      return new Response(JSON.stringify([candle()]))
    }) as unknown as typeof fetch)
    expect(await src.open(START)).toBe(6_372_700_000n)
    expect(JSON.parse(sent)).toEqual({ type: 'candleSnapshot', req: { coin: 'HYPE', interval: '1h', startTime: Number(START) * 1000, endTime: Number(START) * 1000 + 3_599_999 } })
  })

  it('never uses a neighbouring candle, another coin or interval, or bad data', async () => {
    for (const body of [[], [candle({ t: Number(START + 3600n) * 1000 })], [candle({ s: 'BTC' })], [candle({ i: '1m' })], [candle({ o: '0' })], [candle({ o: '-1' })], [candle({ o: '1e3' })], { error: 'x' }]) {
      await expect(createHyperliquidCandles('http://x', reply(body)).open(START)).rejects.toThrow()
    }
    await expect(createHyperliquidCandles('http://x', reply([candle()], 429)).open(START)).rejects.toThrow(/429/)
    await expect(createHyperliquidCandles('http://x', reply([candle()])).open(START + 1n)).rejects.toThrow(/hour boundary/)
  })
})

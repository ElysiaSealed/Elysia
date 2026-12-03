import { parseUnits } from 'viem'
import { z } from 'zod'
import { CANDLE_SECONDS } from '@elysia/shared'

/** Hyperliquid public info API. The ledger records HYPE prices taken from its 1h perpetual candles. */
export const HYPERLIQUID_INFO_URL = 'https://api.hyperliquid.xyz/info'
export const PRICE_COIN = 'HYPE'
/** Same as ElysiaLedger.PRICE_DECIMALS. */
export const PRICE_DECIMALS = 8

export interface CandleSource {
  /** Open price (8 decimals) of the 1h candle that starts at `startSec`. Throws when that candle cannot be read. */
  open(startSec: bigint): Promise<bigint>
}

const candlesSchema = z.array(z.object({ t: z.number(), s: z.string(), i: z.string(), o: z.string().regex(/^\d+(\.\d+)?$/) }))

export function createHyperliquidCandles(url = HYPERLIQUID_INFO_URL, fetchFn: typeof fetch = fetch): CandleSource {
  return {
    async open(startSec) {
      if (startSec % CANDLE_SECONDS !== 0n) throw new Error(`candle start ${startSec} is not on an hour boundary`)
      const startTime = Number(startSec) * 1000
      const res = await fetchFn(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'candleSnapshot', req: { coin: PRICE_COIN, interval: '1h', startTime, endTime: startTime + 3_599_999 } }),
        signal: AbortSignal.timeout(15_000),
      })
      if (!res.ok) throw new Error(`price API answered HTTP ${res.status}`)
      // Only the exact candle counts: a neighbouring candle would put a wrong price on-chain, and it cannot be corrected.
      const candle = candlesSchema.parse(await res.json()).find((c) => c.t === startTime && c.s === PRICE_COIN && c.i === '1h')
      if (!candle) throw new Error(`no ${PRICE_COIN} 1h candle starts at ${startSec}`)
      const price = parseUnits(candle.o, PRICE_DECIMALS)
      if (price <= 0n) throw new Error(`candle at ${startSec} has no positive price`)
      return price
    },
  }
}

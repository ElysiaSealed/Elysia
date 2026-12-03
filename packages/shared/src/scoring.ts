import { DIRECTION, type Direction } from './commit-reveal'

export interface CallScore {
  /** Raw price change in bps (negative when it fell); integer division toward zero, as in Solidity. */
  returnBps: number
  won: boolean
}

/**
 * Same rule as ElysiaLedger.reveal: UP wins when endPrice > startPrice and the return is >= minMoveBps, DOWN wins when
 * endPrice < startPrice and the negated return is >= minMoveBps. Prices are bigints with the same decimals.
 */
export function scoreCall(p: { direction: Direction; startPrice: bigint; endPrice: bigint; minMoveBps?: number }): CallScore {
  if (p.startPrice <= 0n) throw new Error('start price must be positive')
  const ret = Number(((p.endPrice - p.startPrice) * 10_000n) / p.startPrice)
  const min = p.minMoveBps ?? 0
  const won = p.direction === DIRECTION.UP ? p.endPrice > p.startPrice && ret >= min : p.endPrice < p.startPrice && -ret >= min
  return { returnBps: ret, won }
}

/** Length of the price candle used by ElysiaLedger (CANDLE_INTERVAL), in seconds. */
export const CANDLE_SECONDS = 3600n
/** ElysiaLedger.REVEAL_WINDOW: a prediction cannot be revealed later than this after its end time. */
export const REVEAL_WINDOW_SECONDS = 7 * 24 * 3600

/** Same as ElysiaLedger.candleTimes: the first hour boundary strictly after the commit, and strictly after commit + horizon. */
export function candleTimes(committedAt: bigint, horizon: number): { startAt: bigint; endAt: bigint } {
  const next = (t: bigint) => (t / CANDLE_SECONDS + 1n) * CANDLE_SECONDS
  return { startAt: next(committedAt), endAt: next(committedAt + BigInt(horizon)) }
}

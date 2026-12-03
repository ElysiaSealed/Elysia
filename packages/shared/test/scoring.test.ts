import { describe, expect, it } from 'vitest'
import { DIRECTION } from '../src'
import { candleTimes, scoreCall } from '../src/scoring'

const D = 8
const p = (usd: number) => BigInt(Math.round(usd * 10 ** D))

describe('scoreCall (same as ElysiaLedger.reveal)', () => {
  it('UP wins when the price rises; return in bps', () => {
    expect(scoreCall({ direction: DIRECTION.UP, startPrice: p(100), endPrice: p(105) })).toEqual({ returnBps: 500, won: true })
  })
  it('DOWN wins when the price falls; raw return is negative', () => {
    expect(scoreCall({ direction: DIRECTION.DOWN, startPrice: p(100), endPrice: p(90) })).toEqual({ returnBps: -1000, won: true })
  })
  it('wrong direction loses; a flat price loses both ways', () => {
    expect(scoreCall({ direction: DIRECTION.UP, startPrice: p(100), endPrice: p(99) }).won).toBe(false)
    expect(scoreCall({ direction: DIRECTION.UP, startPrice: p(100), endPrice: p(100) }).won).toBe(false)
    expect(scoreCall({ direction: DIRECTION.DOWN, startPrice: p(100), endPrice: p(100) }).won).toBe(false)
  })
  it('minMoveBps: a move below the threshold does not win', () => {
    expect(scoreCall({ direction: DIRECTION.UP, startPrice: p(100), endPrice: p(100.5), minMoveBps: 100 }).won).toBe(false)
    expect(scoreCall({ direction: DIRECTION.UP, startPrice: p(100), endPrice: p(101), minMoveBps: 100 }).won).toBe(true)
  })
  it('integer division toward zero like Solidity; zero start price is rejected', () => {
    expect(scoreCall({ direction: DIRECTION.DOWN, startPrice: 30000n, endPrice: 29999n }).returnBps).toBe(0)
    expect(() => scoreCall({ direction: DIRECTION.UP, startPrice: 0n, endPrice: 1n })).toThrow()
  })
  it('a move under 1 bps still wins in the right direction, as the contract compares prices', () => {
    expect(scoreCall({ direction: DIRECTION.DOWN, startPrice: 30000n, endPrice: 29999n }).won).toBe(true)
    expect(scoreCall({ direction: DIRECTION.UP, startPrice: 30000n, endPrice: 30001n }).won).toBe(true)
    expect(scoreCall({ direction: DIRECTION.UP, startPrice: 30000n, endPrice: 29999n }).won).toBe(false)
  })
})

describe('candleTimes', () => {
  it('uses the first hour boundary strictly after the commit and after commit + horizon', () => {
    expect(candleTimes(7200n, 86400)).toEqual({ startAt: 10800n, endAt: 97200n })
    expect(candleTimes(7199n, 3600)).toEqual({ startAt: 7200n, endAt: 14400n - 3600n })
  })
})

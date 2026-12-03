import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { Address, Hex } from 'viem'
import { costLog, postQueue, proAlerts, predictions, riskguardLog } from '@elysia/db'
import { recoverCommits, revealMatured } from '../src/cycle'
import { newDailyState, runDailyPrediction, type DailyConfig, type DailyDeps } from '../src/daily'
import type { LedgerClient } from '../src/ledger'
import { MockLlm } from '../src/llm'
import type { CandleSource } from '../src/candles'
import { testDb } from './test-db'

const { db, client, configured } = testDb()
let dbUp = !configured
if (configured) try {
  await client`select 1`
  dbUp = true
} catch {
  console.warn('Test Postgres unavailable: daily prediction tests skipped')
}

const NFA = 'Not financial advice.'
const ASSET = '0x00000000000000000000000000000000000000a1' as Address
// Today (UTC) at 10:00: the created_at column uses the real database clock, so the test date must be today.
const NOW = new Date(new Date().toISOString().slice(0, 10) + 'T10:00:00.000Z')
const NOW_SEC = BigInt(Math.floor(NOW.getTime() / 1000))
const h = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as Hex

let commits = 0
const ledger = {
  chainTime: async () => NOW_SEC,
  asset: async () => ASSET,
  findCommit: async () => null,
  findReveal: async () => null,
  commit: async () => {
    commits++
    return { ledgerId: commits, txHash: h(commits), committedAt: NOW_SEC }
  },
} as unknown as LedgerClient

const candles: CandleSource = { open: async () => 6_372_700_000n }
const good = JSON.stringify({ symbol: 'HYPE', direction: 'up', text: `HYPE sits at $63.72. My call for the next 24 hours: up. ${NFA}` })
const bad = JSON.stringify({ symbol: 'HYPE', direction: 'up', text: `Buy HYPE now, it is sure to go up. ${NFA}` })

const cfg: DailyConfig = { hourUtc: 9, maxAttemptsPerDay: 3, minRetryMs: 15 * 60 * 1000 }
const make = (llm: MockLlm, source: CandleSource = candles): DailyDeps => ({
  cycle: { db, ledger, candles: source, encKey: '11'.repeat(32), mode: 'dry' },
  llm,
  cfg,
  state: newDailyState(),
})

describe.skipIf(!dbUp)('daily prediction', () => {
  beforeEach(async () => {
    commits = 0
    await db.delete(proAlerts)
    await db.delete(postQueue)
    await db.delete(riskguardLog)
    await db.delete(predictions)
    await db.delete(costLog)
  })
  afterAll(async () => {
    await client.end()
  })

  it('before the start hour: does nothing', async () => {
    const llm = new MockLlm(() => good)
    expect(await runDailyPrediction(make(llm), new Date(NOW.getTime() - 61 * 60_000))).toBe('not_yet')
    expect(llm.calls).toHaveLength(0)
  })

  it('full cycle: LLM -> RiskGuard -> commit -> approval queue; exactly one per day', async () => {
    const llm = new MockLlm(() => good)
    const d = make(llm)
    expect(await runDailyPrediction(d, NOW)).toBe('queued')
    const [p] = await db.select().from(predictions)
    expect(p).toMatchObject({ status: 'committed', ledgerId: 1, commitTxHash: h(1) })
    const [q] = await db.select().from(postQueue)
    expect(q).toMatchObject({ kind: 'prediction', predictionId: p!.id, mode: 'dry' })
    expect(q!.status).toBe('pending_approval') // human-in-the-loop
    // next loop on the same day: no second prediction and no new LLM call
    const callsBefore = llm.calls.length
    expect(await runDailyPrediction(d, new Date(NOW.getTime() + 3_600_000))).toBe('idle')
    expect(llm.calls).toHaveLength(callsBefore)
    expect(commits).toBe(1)
    expect(await db.select().from(predictions)).toHaveLength(1)
  })

  it('a draft blocked by RiskGuard is NOT committed or stored; the decision is logged', async () => {
    const llm = new MockLlm(() => bad)
    expect(await runDailyPrediction(make(llm), NOW)).toBe('blocked')
    expect(commits).toBe(0)
    expect(await db.select().from(predictions)).toHaveLength(0)
    expect((await db.select().from(riskguardLog))[0]!.allowed).toBe(false)
  })

  it('no price candle: no prediction and the LLM is not called', async () => {
    const llm = new MockLlm(() => good)
    const down: CandleSource = { open: async () => { throw new Error('price API down') } }
    expect(await runDailyPrediction(make(llm, down), NOW)).toBe('no_data')
    expect(llm.calls).toHaveLength(0)
    expect(commits).toBe(0)
  })

  it('failed attempts are limited: minimum gap, then the daily cap', async () => {
    const llm = new MockLlm(() => bad)
    const d = make(llm)
    expect(await runDailyPrediction(d, NOW)).toBe('blocked')
    expect(await runDailyPrediction(d, new Date(NOW.getTime() + 60_000))).toBe('retry_later')
    expect(await runDailyPrediction(d, new Date(NOW.getTime() + 16 * 60_000))).toBe('blocked')
    expect(await runDailyPrediction(d, new Date(NOW.getTime() + 32 * 60_000))).toBe('blocked')
    expect(await runDailyPrediction(d, new Date(NOW.getTime() + 48 * 60_000))).toBe('limit')
    // the count resets the next day
    expect(await runDailyPrediction(d, new Date(NOW.getTime() + 86_400_000))).toBe('blocked')
  })

  it('resumes a draft whose commit failed without creating a new prediction', async () => {
    const llm = new MockLlm(() => good)
    const flaky = { ...ledger, commit: async () => { throw new Error('rpc down') } } as unknown as LedgerClient
    const d = make(llm)
    d.cycle = { ...d.cycle, ledger: flaky }
    await expect(runDailyPrediction(d, NOW)).rejects.toThrow('rpc down')
    expect((await db.select().from(predictions))[0]!.status).toBe('draft')
    d.cycle = { ...d.cycle, ledger }
    expect(await runDailyPrediction(d, new Date(NOW.getTime() + 60_000))).toBe('queued')
    expect(await db.select().from(predictions)).toHaveLength(1)
    expect((await db.select().from(predictions))[0]!.status).toBe('committed')
    expect(llm.calls).toHaveLength(1)
  })

  it('records a commit that reached the chain although the receipt was lost, without sending again', async () => {
    const lost = { ...ledger, commit: async () => { throw new Error('receipt timeout') } } as unknown as LedgerClient
    const d = make(new MockLlm(() => good))
    d.cycle = { ...d.cycle, ledger: lost }
    await expect(runDailyPrediction(d, NOW)).rejects.toThrow('receipt timeout')

    const onChain = { ...ledger, findCommit: async () => ({ ledgerId: 7, txHash: h(7), committedAt: NOW_SEC }) } as unknown as LedgerClient
    expect(await recoverCommits({ ...d.cycle, ledger: onChain }, Number(NOW_SEC))).toHaveLength(1)
    const [row] = await db.select().from(predictions)
    expect(row).toMatchObject({ status: 'committed', ledgerId: 7, commitTxHash: h(7) })
    expect(commits).toBe(0)
  })

  it('records a reveal that is already on-chain without reading candles or sending again', async () => {
    const d = make(new MockLlm(() => good))
    await runDailyPrediction(d, NOW)
    const [before] = await db.select().from(predictions)
    const revealedOnChain = {
      ...ledger,
      chainTime: async () => BigInt(before!.maturesAt!.getTime() / 1000) + 8n * 86_400n, // already past the reveal window
      findReveal: async () => ({ txHash: h(99), won: false, returnBps: -250n, startPrice: 100n, endPrice: 97n }),
      reveal: async () => { throw new Error('must not send') },
    } as unknown as LedgerClient
    const noCandles: CandleSource = { open: async () => { throw new Error('must not read') } }
    expect(await revealMatured({ ...d.cycle, ledger: revealedOnChain, candles: noCandles })).toEqual([before!.id])
    const [row] = await db.select().from(predictions)
    expect(row).toMatchObject({ status: 'revealed', revealTxHash: h(99), won: false, returnBps: -250, startPrice: '100', endPrice: '97' })
    expect(row?.revealedText).toContain('HYPE')
  })
})

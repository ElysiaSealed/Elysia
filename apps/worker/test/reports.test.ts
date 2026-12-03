import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { costLog, ponsTokens, ponsTrades, postQueue, proAlerts, riskguardLog, whaleTransfers } from '@elysia/db'
import { MockLlm } from '../src/llm'
import type { FeedHistory, OracleAsset } from '../src/oracle'
import { runDailyReports, type ReportConfig, type ReportDeps } from '../src/reports'
import { safeSymbol } from '../src/facts'
import { testDb } from './test-db'

const { db, client, configured } = testDb()
let dbUp = !configured
if (configured) try {
  await client`select 1`
  dbUp = true
} catch {
  console.warn('Test Postgres unavailable: daily report tests skipped')
}

// Today (UTC) 10:00: the created_at column uses the real database clock, so the test date must be today.
const NOW = new Date(new Date().toISOString().slice(0, 10) + 'T10:00:00.000Z')
const NOW_SEC = BigInt(Math.floor(NOW.getTime() / 1000))
const H = 3600n
const NVDA: OracleAsset = { symbol: 'NVDA', asset: '0x00000000000000000000000000000000000000a1', feed: '0x00000000000000000000000000000000000000f1' }

/** Fake history: rounds of [answer, updatedAt]; ascending id. */
function history(rounds: [bigint, bigint][]): FeedHistory {
  const info = (i: number) => ({ roundId: BigInt(i + 1), answer: rounds[i]![0], updatedAt: rounds[i]![1] })
  return {
    latest: async () => ({ ...info(rounds.length - 1), decimals: 8 }),
    round: async (_f, id) => (Number(id) >= 1 && Number(id) <= rounds.length ? info(Number(id) - 1) : null),
  }
}
// 200.00 (25 hours ago) -> 200.70 now: +35 bps, 25-hour window
const freshHistory = () => history([[20_000_000_000n, NOW_SEC - 25n * H], [20_070_000_000n, NOW_SEC - 60n]])

const cfg: ReportConfig = { summaryHourUtc: 9, ponsHourUtc: 9, stockAssets: [NVDA], maxAttemptsPerDay: 3, minRetryMs: 15 * 60_000 }
const make = (llm: MockLlm, h: FeedHistory = freshHistory(), c: Partial<ReportConfig> = {}): ReportDeps => ({
  db,
  llm,
  mode: 'dry',
  history: h,
  cfg: { ...cfg, ...c },
  state: new Map(),
})

const goodSummary = 'NVDA sits at $200.70, up 0.35% (35 bps) over the last 25 hours. 2 large transfers moved 4200 tokens.'
const json = (text: string) => JSON.stringify({ text })
const MIN = 60_000

async function clean() {
  await db.delete(proAlerts)
  await db.delete(postQueue)
  await db.delete(riskguardLog)
  await db.delete(costLog)
  await db.delete(ponsTrades)
  await db.delete(ponsTokens)
  await db.delete(whaleTransfers)
}

afterAll(async () => {
  if (dbUp) await clean()
  await client.end()
})

async function seedWhales() {
  const base = { token: NVDA.asset, from: '0x01', to: '0x02', amount: '2100000000000000000000', decimals: 18, blockNumber: 1n }
  await db.insert(whaleTransfers).values([
    { ...base, id: 'w1', at: new Date(NOW.getTime() - 3_600_000) },
    { ...base, id: 'w2', at: new Date(NOW.getTime() - 7_200_000) },
    { ...base, id: 'w3', at: new Date(NOW.getTime() - 30 * 3_600_000) }, // outside 24 hours
  ])
}

describe('safeSymbol', () => {
  it('only short alphanumeric symbols; ads, spaces and odd symbols are dropped', () => {
    expect(safeSymbol('DODO')).toBe('DODO')
    expect(safeSymbol('Buy now http://x.io')).toBeNull()
    expect(safeSymbol('A')).toBeNull()
    expect(safeSymbol('$PEPE')).toBeNull()
    expect(safeSymbol('ABCDEFGHIJK')).toBeNull()
    expect(safeSymbol(null)).toBeNull()
  })
})

describe.skipIf(!dbUp)('Stock Token daily summary', () => {
  beforeEach(clean)

  it('oracle data + change + whale -> approval queue, with traced facts', async () => {
    await seedWhales()
    const llm = new MockLlm(() => json(goodSummary))
    const r = await runDailyReports(make(llm), NOW)
    expect(r.summary).toBe('queued')
    const [row] = await db.select().from(postQueue)
    expect(row).toMatchObject({ kind: 'daily_summary', status: 'pending_approval', mode: 'dry', content: goodSummary })
    // the prompt carries real data and forbids discussing the DEX (no DEX price source)
    const prompt = llm.calls[0]!.user
    expect(prompt).toContain('$200.70')
    expect(prompt).toContain('35 bps')
    expect(prompt).toContain('4200')
    expect(prompt).toContain('do not discuss DEX prices')
    expect(llm.calls[0]!.tier).toBe('small')
  })

  it('idempotent: once queued today, the LLM is not called again', async () => {
    await seedWhales()
    const llm = new MockLlm(() => json(goodSummary))
    const d = make(llm)
    await runDailyReports(d, NOW)
    const again = await runDailyReports(d, NOW)
    expect(again.summary).toBe('done')
    expect(llm.calls).toHaveLength(1)
  })

  it('not time yet: does nothing', async () => {
    const llm = new MockLlm(() => json(goodSummary))
    const r = await runDailyReports(make(llm, freshHistory(), { summaryHourUtc: 12, ponsHourUtc: 12 }), NOW)
    expect(r).toEqual({ summary: 'not_yet', pons: 'not_yet' })
    expect(llm.calls).toHaveLength(0)
  })

  it('numbers not in the data are blocked by RiskGuard (NUMBER_UNTRACED); attempts are limited per day', async () => {
    const llm = new MockLlm(() => json('NVDA sits at $200.70 and moved 5% over the last 25 hours.'))
    const d = make(llm)
    expect((await runDailyReports(d, NOW)).summary).toBe('blocked')
    expect((await db.select().from(postQueue))[0]!.status).toBe('rejected')
    expect((await runDailyReports(d, new Date(NOW.getTime() + 5 * MIN))).summary).toBe('retry_later') // too soon
    expect(llm.calls).toHaveLength(1)
    expect((await runDailyReports(d, new Date(NOW.getTime() + 20 * MIN))).summary).toBe('blocked')
    expect((await runDailyReports(d, new Date(NOW.getTime() + 40 * MIN))).summary).toBe('blocked')
    expect((await runDailyReports(d, new Date(NOW.getTime() + 60 * MIN))).summary).toBe('limit') // 3 attempts
    expect(llm.calls).toHaveLength(3)
  })

  it('calls to buy and price targets are blocked', async () => {
    const buy = await runDailyReports(make(new MockLlm(() => json('Buy NVDA at $200.70 now.'))), NOW)
    expect(buy.summary).toBe('blocked')
  })

  it('stale feed, zero price or read failure: no post and the LLM is not called (we do not know)', async () => {
    const llm = new MockLlm(() => json(goodSummary))
    const stale = history([[20_000_000_000n, NOW_SEC - 10n * 24n * H], [20_070_000_000n, NOW_SEC - 5n * 24n * H]])
    expect((await runDailyReports(make(llm, stale), NOW)).summary).toBe('no_data')
    const broken: FeedHistory = { latest: async () => { throw new Error('rpc') }, round: async () => null }
    expect((await runDailyReports(make(llm, broken), NOW)).summary).toBe('no_data')
    expect(llm.calls).toHaveLength(0)
    expect(await db.select().from(postQueue)).toHaveLength(0)
  })

  it('not enough history: still created without a change figure (no guessing)', async () => {
    const llm = new MockLlm(() => json('NVDA sits at $200.70. The daily change is not known yet.'))
    const one = history([[20_070_000_000n, NOW_SEC - 60n]])
    expect((await runDailyReports(make(llm, one), NOW)).summary).toBe('queued')
    expect(llm.calls[0]!.user).toContain('"change":null')
  })

  it('LLM failure: caught per report, not thrown into the worker cycle', async () => {
    const llm = new MockLlm(() => 'not json')
    const r = await runDailyReports(make(llm), NOW)
    expect(r.summary).toBe('error')
  })
})

describe.skipIf(!dbUp)('Pons V2 report', () => {
  beforeEach(clean)
  const T = '0x00000000000000000000000000000000000000c3'
  const hoursAgo = (n: number) => new Date(NOW.getTime() - n * 3_600_000)

  async function launch(address: string, symbol: string, ageHours: number, over: Partial<typeof ponsTokens.$inferInsert> = {}) {
    await db.insert(ponsTokens).values({
      address,
      curve: '0x00000000000000000000000000000000000000ee',
      creator: '0x00000000000000000000000000000000000000d1',
      name: symbol,
      symbol,
      launchedAt: hoursAgo(ageHours),
      creatorTaxBps: 1500,
      topHolderShareBps: 2500,
      redFlags: ['High creator tax', 'Holders concentrated'],
      blockNumber: 1n,
      ...over,
    })
  }
  async function trades(token: string, n: number) {
    await db.insert(ponsTrades).values(
      Array.from({ length: n }, (_, i) => ({
        id: `${token}-${i}`,
        token,
        trader: '0x00000000000000000000000000000000000000d2',
        side: (i % 2 ? 'sell' : 'buy') as 'buy' | 'sell',
        tokenAmount: '1',
        quoteAmount: '1',
        quoteDecimals: 18,
        at: hoursAgo(1),
        blockNumber: 2n,
      })),
    )
  }
  const text = 'Most active Pons launch: DODO with 4 trades in the last 24 hours. Creator tax 15.00% (1500 bps), top holder 25.00% (2500 bps).'

  it('busiest launch + red flags -> queue; tokens limited to age >= 1 hour', async () => {
    await launch(T, 'DODO', 5)
    await trades(T, 4)
    const llm = new MockLlm(() => json(text))
    const r = await runDailyReports(make(llm, history([])), NOW)
    expect(r.pons).toBe('queued')
    const [row] = await db.select().from(postQueue)
    expect(row).toMatchObject({ kind: 'pons_report', status: 'pending_approval' })
    const prompt = llm.calls[0]!.user
    expect(prompt).toContain('"symbol":"DODO"')
    expect(prompt).toContain('"tradesLast24h":4')
    expect(prompt).toContain('High creator tax')
    expect(prompt).not.toContain(T) // the address is not sent to the LLM
  })

  it('tokens younger than 1 hour are never discussed; no candidate = no post', async () => {
    await launch(T, 'NEWB', 0.5)
    await trades(T, 9)
    const llm = new MockLlm(() => json(text))
    expect((await runDailyReports(make(llm, history([])), NOW)).pons).toBe('no_data')
    expect(llm.calls).toHaveLength(0)
  })

  it('an old token that happens to be busy is not a "launch": ignored', async () => {
    await launch(T, 'OLDY', 48)
    await trades(T, 9)
    expect((await runDailyReports(make(new MockLlm(() => json(text)), history([])), NOW)).pons).toBe('no_data')
  })

  it('graduations within 24 hours are reported even without a new launch', async () => {
    await launch(T, 'GRAD', 72, { graduatedAt: hoursAgo(2) })
    const ok = new MockLlm(() => json('1 Pons token graduated today: GRAD.'))
    const r = await runDailyReports(make(ok, history([])), NOW)
    expect(r.pons).toBe('queued')
    expect(ok.calls[0]!.user).toContain('"graduationsLast24h":{"count":1,"symbols":["GRAD"]}')
    expect((await runDailyReports(make(ok, history([])), NOW)).pons).toBe('done') // already exists today
  })

  it('hostile token name: the symbol is sanitised before the LLM; a "BUY" that gets through is still blocked by RiskGuard', async () => {
    await launch(T, 'Beli http://x.io sekarang', 5)
    await trades(T, 4)
    const llm = new MockLlm(() => json('The most active launch logged 4 trades. Creator tax 15.00% (1500 bps).'))
    await runDailyReports(make(llm, history([])), NOW)
    expect(llm.calls[0]!.user).not.toContain('http')
    expect(llm.calls[0]!.user).toContain('token without a safe symbol to display')

    await clean()
    await launch(T, 'BUY', 5)
    await trades(T, 4)
    const echo = new MockLlm(() => json('BUY is the most active launch with 4 trades.'))
    expect((await runDailyReports(make(echo, history([])), NOW)).pons).toBe('blocked')
  })
})

describe.skipIf(!dbUp)('daily summary: DEX vs oracle gap', () => {
  beforeEach(clean)
  // oracle $200.70 (+35 bps / 25 hours); fake DEX quote
  const quote = (priceE8: bigint): ReportDeps['dex'] => async () => ({ priceE8, poolId: `0x${'ab'.repeat(32)}`, depthUsdg: '4220289', poolsChecked: 43 })
  const withDex = (llm: MockLlm, dex: ReportDeps['dex']): ReportDeps => ({ ...make(llm), dex })

  it('DEX above oracle: the gap enters the prompt, facts are traced, the post is queued', async () => {
    const text = 'NVDA sits at $200.70, up 0.35% (35 bps) over the last 25 hours. The DEX price of $205.02 sits 2.15% above the oracle (215 bps).'
    const llm = new MockLlm(() => json(text))
    const r = await runDailyReports(withDex(llm, quote(20_502_000_000n)), NOW)
    expect(r.summary).toBe('queued')
    const prompt = llm.calls[0]!.user
    expect(prompt).toContain('"dex":{"price":"$205.02"')
    expect(prompt).toContain('"direction":"above"')
    expect(prompt).toContain('215 bps')
    expect(prompt).toContain('is present')
    expect((await db.select().from(postQueue))[0]).toMatchObject({ status: 'pending_approval', content: text })
  })

  it('DEX below oracle: direction "below", bps rounded toward zero', async () => {
    const llm = new MockLlm(() => json('NVDA sits at $200.70. The DEX price of $199.00 sits 0.84% below the oracle (84 bps).'))
    const r = await runDailyReports(withDex(llm, quote(19_900_000_000n)), NOW)
    expect(r.summary).toBe('queued')
    expect(llm.calls[0]!.user).toContain('"direction":"below"')
    expect(llm.calls[0]!.user).toContain('"bps":"84 bps"')
  })

  it('DEX numbers not in the data are still blocked (NUMBER_UNTRACED)', async () => {
    const llm = new MockLlm(() => json('NVDA sits at $200.70. The DEX price of $205.02 sits 3% above the oracle.'))
    expect((await runDailyReports(withDex(llm, quote(20_502_000_000n)), NOW)).summary).toBe('blocked')
  })

  it('an implausible gap (> 20%) is dropped: the summary does not mention DEX', async () => {
    const llm = new MockLlm(() => json('NVDA sits at $200.70, up 0.35% (35 bps) over the last 25 hours.'))
    const r = await runDailyReports(withDex(llm, quote(10_000_000_000n)), NOW) // $100 vs $200,70 = -50%
    expect(r.summary).toBe('queued')
    expect(llm.calls[0]!.user).toContain('"dex":null')
    expect(llm.calls[0]!.user).toContain('DEX prices are not available')
  })

  it('DEX failure or no deep enough pool: the summary is still created without DEX', async () => {
    const llm = new MockLlm(() => json('NVDA sits at $200.70, up 0.35% (35 bps) over the last 25 hours.'))
    const boom = await runDailyReports(withDex(llm, async () => { throw new Error('rpc') }), NOW)
    expect(boom.summary).toBe('queued')
    await clean()
    const none = await runDailyReports(withDex(llm, async () => null), NOW)
    expect(none.summary).toBe('queued')
    expect(llm.calls.every((c) => c.user.includes('"dex":null'))).toBe(true)
  })
})

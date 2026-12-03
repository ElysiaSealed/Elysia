import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { kolAccounts, kolCalls } from '@elysia/db'
import { addCall, addKol, scoreDueKolCalls } from '../src/kol'
import type { FeedReader, OracleAsset } from '../src/oracle'
import { testDb } from './test-db'

const { db, client, configured } = testDb()
let dbUp = !configured
if (configured) try {
  await client`select 1`
  dbUp = true
} catch {
  console.warn('Test Postgres unavailable: KOL tests skipped')
}

const FEED = '0x00000000000000000000000000000000000000f1'
const asset: OracleAsset = { symbol: 'NVDA', asset: '0x00000000000000000000000000000000000000a1', feed: FEED }
const T0 = new Date('2026-12-01T00:00:00.000Z')
const sec = (d: Date) => BigInt(Math.floor(d.getTime() / 1000))
const reader =
  (answer: bigint, updatedAt: Date): FeedReader =>
  async () => ({ answer, decimals: 8, updatedAt: sec(updatedAt) })
const LINK = 'https://x.com/someone/status/123'

describe.skipIf(!dbUp)('KOL', () => {
  beforeEach(async () => {
    await db.delete(kolCalls)
    await db.delete(kolAccounts)
    await addKol(db, '@SomeOne', 'Some One')
  })
  afterAll(async () => {
    await client.end()
  })
  const call = (over: Partial<Parameters<typeof addCall>[2]> = {}, read = reader(10_000_000_000n, T0)) =>
    addCall(db, read, { handle: 'someone', asset, direction: 'up', horizonDays: 7, sourceUrl: LINK, text: 'NVDA up', ...over }, T0)

  it('handles are normalised; invalid handles are rejected', async () => {
    const [k] = await db.select().from(kolAccounts)
    expect(k!.handle).toBe('someone')
    await expect(addKol(db, 'bad handle!', 'x')).rejects.toThrow()
  })

  it('addCall: records the oracle start price and maturity; rejects unknown KOLs, non-X links, stale prices', async () => {
    const c = await call()
    expect(c).toMatchObject({ startPrice: '10000000000', priceDecimals: 8, direction: 1 })
    expect(c.maturesAt.toISOString()).toBe('2026-12-08T00:00:00.000Z')
    await expect(call({ handle: 'nobody' })).rejects.toThrow(/not registered/)
    await expect(call({ sourceUrl: 'https://evil.test/x' })).rejects.toThrow(/X post link/)
    await expect(call({}, reader(10_000_000_000n, new Date(T0.getTime() - 4 * 86_400_000)))).rejects.toThrow(/not fresh/)
  })

  it('scoreDueKolCalls: ledger rules after maturity; not yet due or stale rounds are skipped', async () => {
    await call() // up, start 100
    const after = new Date('2026-12-08T06:00:00.000Z')
    const early = new Date('2026-12-07T12:00:00Z')
    expect(await scoreDueKolCalls(db, reader(10_500_000_000n, new Date('2026-12-07T00:00:00Z')), [asset], early)).toEqual({ scored: 0, skipped: 0 })
    expect(await scoreDueKolCalls(db, reader(10_500_000_000n, new Date('2026-12-07T23:00:00Z')), [asset], after)).toEqual({ scored: 0, skipped: 1 })
    expect(await scoreDueKolCalls(db, reader(10_500_000_000n, new Date('2026-12-08T05:00:00Z')), [asset], after)).toEqual({ scored: 1, skipped: 0 })
    const [c] = await db.select().from(kolCalls)
    expect(c).toMatchObject({ won: true, returnBps: 500, endPrice: '10500000000' })
    expect(await scoreDueKolCalls(db, reader(1n, after), [asset], after)).toEqual({ scored: 0, skipped: 0 })
  })

  it('a correct down call wins with a negative raw return', async () => {
    await call({ direction: 'down' })
    await scoreDueKolCalls(db, reader(9_000_000_000n, new Date('2026-12-08T01:00:00Z')), [asset], new Date('2026-12-08T02:00:00Z'))
    const [c] = await db.select().from(kolCalls)
    expect(c).toMatchObject({ won: true, returnBps: -1000 })
  })
})

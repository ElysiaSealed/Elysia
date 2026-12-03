import { lt } from 'drizzle-orm'
import { priceSnapshots } from '@elysia/db'
import { MAX_PLAUSIBLE_GAP_BPS, dexGapBps, type DexSource } from './dex'
import { DEFAULT_MAX_STALE_SECONDS, type FeedHistory, type OracleAsset } from './oracle'
import type { Db } from './queue'

export interface MarketDeps {
  db: Db
  history: FeedHistory
  /** Optional; without it only the oracle price is recorded. */
  dex?: DexSource
  assets: readonly OracleAsset[]
  /** Older snapshots are deleted (the API only reads 24 hours). */
  retentionMs: number
}

export interface MarketResult {
  oracle: number
  dex: number
}

/**
 * Records the oracle price (and DEX price when a deep enough pool exists with a plausible gap) per asset in price_snapshots.
 * The `asset` column holds the symbol (e.g. "NVDA"). One failing asset does not stop the others; stale or unreadable ones are skipped.
 * Oracle and DEX of one asset share the same `at` so the API can pair them.
 */
export async function recordMarketSnapshots(d: MarketDeps, now: Date = new Date()): Promise<MarketResult> {
  const nowSec = BigInt(Math.floor(now.getTime() / 1000))
  const res: MarketResult = { oracle: 0, dex: 0 }
  for (const a of d.assets) {
    let latest
    try {
      latest = await d.history.latest(a.feed)
    } catch {
      continue
    }
    if (latest.answer <= 0n || latest.updatedAt === 0n || nowSec - latest.updatedAt > BigInt(DEFAULT_MAX_STALE_SECONDS)) continue
    await d.db.insert(priceSnapshots).values({ asset: a.symbol, source: 'oracle', price: latest.answer.toString(), decimals: latest.decimals, roundId: latest.roundId.toString(), at: now })
    res.oracle++
    if (!d.dex) continue
    try {
      const q = await d.dex(a.asset)
      if (!q) continue
      const gap = dexGapBps(q.priceE8, latest.answer, latest.decimals)
      if (gap === null || Math.abs(gap) > MAX_PLAUSIBLE_GAP_BPS) continue
      await d.db.insert(priceSnapshots).values({ asset: a.symbol, source: 'dex', price: q.priceE8.toString(), decimals: 8, at: now })
      res.dex++
    } catch {
      // DEX failed briefly: the DEX series has a gap, the oracle price is still recorded.
    }
  }
  await d.db.delete(priceSnapshots).where(lt(priceSnapshots.at, new Date(now.getTime() - d.retentionMs)))
  return res
}

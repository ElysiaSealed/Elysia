import type { Address, Hex } from 'viem'
import type { FeedReader, FeedReading } from './oracle'

/**
 * TESTNET KEEPER. Robinhood Chain Testnet has no Chainlink feeds, so the testnet ElysiaLedger uses MockAggregator.
 * The keeper copies MAINNET Chainlink prices (NVDA, ETH) to those mock feeds, mimicking real Chainlink behaviour:
 * push a new round when the heartbeat expires or the price moves >= deviationBps. Without a new round after maturity,
 * a prediction reveal fails ("no oracle round after maturity yet").
 *
 * Uses its OWN wallet (KEEPER_PRIVATE_KEY), not the agent wallet: the agent may only commit() and reveal().
 * MockAggregator.push() is open to anyone, so this applies to testnet only.
 */
export interface MirrorFeed {
  symbol: string
  /**
   * Real Chainlink feed on mainnet (null when httpSource is used).
   * When null, httpSource must be provided.
   */
  source: Address | null
  /**
   * Alternative HTTP price source for assets without Chainlink.
   * Called without arguments; returns a FeedReading with 8 decimals.
   * Takes priority over source when both exist.
   */
  httpSource?: () => Promise<FeedReading>
  /** MockAggregator on the target testnet. */
  target: Address
}

export interface KeeperConfig {
  /** Push a new round when the target round is older than this. */
  heartbeatSeconds: number
  /** Push when the source price differs from the target by this much (bps). */
  deviationBps: number
  /** A source price older than this is stale: not copied. */
  maxSourceStaleSeconds: number
}

export const DEFAULT_KEEPER_CONFIG: KeeperConfig = { heartbeatSeconds: 6 * 3600, deviationBps: 50, maxSourceStaleSeconds: 3 * 24 * 3600 }

export interface KeeperDeps {
  readSource: FeedReader
  readTarget: FeedReader
  /** Send push(answer, updatedAt) to the target and wait for a successful receipt. */
  push(target: Address, answer: bigint, updatedAt: bigint): Promise<Hex>
  /** Testnet chain time (seconds): pushed rounds use it so round order stays consistent with contract verification. */
  chainNowSec(): Promise<bigint>
  /** Real time (seconds) used to judge the freshness of the mainnet source price. */
  sourceNowSec(): bigint
  cfg: KeeperConfig
  mirrors: readonly MirrorFeed[]
}

export type MirrorAction = 'pushed' | 'fresh_enough' | 'source_stale' | 'source_error' | 'target_error' | 'decimals_mismatch' | 'push_failed'
export interface MirrorResult {
  symbol: string
  action: MirrorAction
  txHash?: Hex
  price?: string
}

export async function mirrorPrices(d: KeeperDeps): Promise<MirrorResult[]> {
  const out: MirrorResult[] = []
  const now = await d.chainNowSec()
  for (const m of d.mirrors) {
    let src
    try {
      if (m.httpSource) {
        src = await m.httpSource()
      } else {
        if (!m.source) { out.push({ symbol: m.symbol, action: 'source_error' }); continue }
        src = await d.readSource(m.source)
      }
    } catch {
      out.push({ symbol: m.symbol, action: 'source_error' })
      continue
    }
    if (src.answer <= 0n || d.sourceNowSec() - src.updatedAt > BigInt(d.cfg.maxSourceStaleSeconds)) {
      out.push({ symbol: m.symbol, action: 'source_stale' })
      continue
    }
    let tgt
    try {
      tgt = await d.readTarget(m.target)
    } catch {
      out.push({ symbol: m.symbol, action: 'target_error' })
      continue
    }
    if (tgt.decimals !== src.decimals) {
      out.push({ symbol: m.symbol, action: 'decimals_mismatch' })
      continue
    }
    const age = now - tgt.updatedAt
    const deviationBps = tgt.answer > 0n ? ((src.answer > tgt.answer ? src.answer - tgt.answer : tgt.answer - src.answer) * 10_000n) / tgt.answer : 10_000n
    const due = age >= BigInt(d.cfg.heartbeatSeconds) || deviationBps >= BigInt(d.cfg.deviationBps)
    if (!due) {
      out.push({ symbol: m.symbol, action: 'fresh_enough' })
      continue
    }
    try {
      const txHash = await d.push(m.target, src.answer, now)
      out.push({ symbol: m.symbol, action: 'pushed', txHash, price: src.answer.toString() })
    } catch {
      out.push({ symbol: m.symbol, action: 'push_failed' })
    }
  }
  return out
}

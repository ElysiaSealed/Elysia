import { getAddress } from 'viem'
import { ponsTokens, type createDb } from '@elysia/db'
import type { Launchpad } from '@elysia/shared'

type Db = ReturnType<typeof createDb>['db']

/** Decoded PoolManager Initialize log (minimal shape, so it can be tested without RPC). */
export interface PoolLog {
  address: string
  args: { currency0: string; currency1: string; hooks: string }
  blockNumber: bigint
  transactionHash: `0x${string}`
}

export interface Launch {
  token: `0x${string}`
  quote: `0x${string}`
  launchpad: Launchpad['name']
  blockNumber: bigint
  transactionHash: `0x${string}`
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/**
 * Pools opened by a known launchpad hook. The launched token is the side that is not a quote currency.
 * A pool with two or zero quote sides is skipped and counted: which token is new cannot be known, so it is not guessed.
 */
export function selectLaunches(
  logs: readonly PoolLog[],
  launchpads: readonly Launchpad[],
  quotes: readonly string[],
): { launches: Launch[]; skipped: number } {
  const launches: Launch[] = []
  let skipped = 0
  for (const log of logs) {
    // Both the emitter and the hook must match: anyone can deploy a contract that emits the same event.
    const pad = launchpads.find((p) => same(p.poolManager, log.address) && same(p.hook, log.args.hooks))
    if (!pad) continue
    const { currency0: a, currency1: b } = log.args
    const aQuote = quotes.some((q) => same(q, a))
    const bQuote = quotes.some((q) => same(q, b))
    if (aQuote === bQuote) {
      skipped++
      continue
    }
    launches.push({
      token: getAddress(aQuote ? b : a),
      quote: getAddress(aQuote ? a : b),
      launchpad: pad.name,
      blockNumber: log.blockNumber,
      transactionHash: log.transactionHash,
    })
  }
  return { launches, skipped }
}

export interface LaunchReader {
  /** Sender of the transaction that opened the pool. Must throw on failure so the chunk is retried. */
  creatorOf(hash: `0x${string}`): Promise<string>
  /** Token name or symbol; null when it cannot be read. */
  readText(token: `0x${string}`, fn: 'name' | 'symbol'): Promise<string | null>
  blockTime(blockNumber: bigint): Promise<Date>
}

/** Token text is chosen by strangers: strip NUL (Postgres rejects it) and cap the length. */
const clip = (s: string | null) => (s === null ? null : s.replaceAll('\u0000', '').slice(0, 64))

export async function readLaunches(reader: LaunchReader, launches: readonly Launch[]) {
  const rows: (typeof ponsTokens.$inferInsert)[] = []
  for (const l of launches) {
    const [creator, name, symbol, launchedAt] = await Promise.all([
      reader.creatorOf(l.transactionHash),
      reader.readText(l.token, 'name'),
      reader.readText(l.token, 'symbol'),
      reader.blockTime(l.blockNumber),
    ])
    rows.push({
      address: l.token,
      pairToken: l.quote,
      creator: getAddress(creator),
      name: clip(name),
      symbol: clip(symbol),
      launchedAt,
      blockNumber: l.blockNumber,
      launchpad: l.launchpad,
    })
  }
  return rows
}

/** Idempotent: a token keeps its first launch row. Returns how many rows were new. */
export async function insertLaunches(db: Db, rows: (typeof ponsTokens.$inferInsert)[]): Promise<number> {
  if (!rows.length) return 0
  const inserted = await db.insert(ponsTokens).values(rows).onConflictDoNothing().returning({ address: ponsTokens.address })
  return inserted.length
}

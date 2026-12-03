import { and, count, desc, eq, gte, sql, type SQL } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import { getAddress } from 'viem'
import { ponsTokens, ponsTrades, whaleTransfers } from '@elysia/db'
import type { Db } from './queue'

const HOUR_MS = 3_600_000
export const DAY_MS = 24 * HOUR_MS

/** Red flags allowed to reach the prompt or text. Other values from the database are dropped (on-chain data is untrusted input). */
export const KNOWN_RED_FLAGS = ['High creator tax', 'Holders concentrated'] as const

/**
 * A token symbol is chosen by the token creator (untrusted input: it may contain ads, "BUY", or instructions for the LLM).
 * Only short alphanumeric symbols are used; otherwise null (the text uses a generic name).
 */
export const safeSymbol = (s: string | null): string | null => (s && /^[A-Za-z0-9]{2,10}$/.test(s) ? s : null)

export interface TokenFacts {
  address: string
  symbol: string | null
  ageSeconds: number
  graduated: boolean
  creatorTaxBps: number | null
  topHolderShareBps: number | null
  trades: { total: number; buys: number; sells: number }
  redFlags: string[]
}

/** Case-insensitive address comparison (stored addresses are either checksummed or lowercase). */
const sameAddress = (col: AnyPgColumn, address: string): SQL => sql`lower(${col}) = ${address.toLowerCase()}`

/** Facts about one token from the indexer. Null when the token is unknown (answer: we do not know). */
export async function loadTokenFacts(db: Db, address: string, now: Date): Promise<TokenFacts | null> {
  const [t] = await db.select().from(ponsTokens).where(sameAddress(ponsTokens.address, address))
  if (!t) return null
  const side = async (s: 'buy' | 'sell') =>
    Number((await db.select({ n: count() }).from(ponsTrades).where(and(sameAddress(ponsTrades.token, t.address), eq(ponsTrades.side, s))))[0]!.n)
  const [buys, sells] = await Promise.all([side('buy'), side('sell')])
  return {
    address: getAddress(t.address),
    symbol: safeSymbol(t.symbol),
    ageSeconds: Math.max(0, Math.floor((now.getTime() - t.launchedAt.getTime()) / 1000)),
    graduated: t.graduatedAt !== null,
    creatorTaxBps: t.creatorTaxBps,
    topHolderShareBps: t.topHolderShareBps,
    trades: { total: buys + sells, buys, sells },
    redFlags: t.redFlags.filter((f) => (KNOWN_RED_FLAGS as readonly string[]).includes(f)),
  }
}

export interface PonsHighlights {
  /** The launch (in the last 24 hours) with the most trades; age >= 1 hour. */
  top: (TokenFacts & { trades24h: number }) | null
  /** All launches that qualify for `top`, ordered by trades (max PULSE_CANDIDATES). Used by pulse so a covered token does not hide the others. */
  launches: (TokenFacts & { trades24h: number })[]
  /** Tokens that graduated in the last 24 hours; age >= 1 hour (max PULSE_CANDIDATES). */
  graduated: TokenFacts[]
}

/** Number of candidates returned per kind; pulse picks one not yet covered. */
const PULSE_CANDIDATES = 10

export async function loadPonsHighlights(db: Db, now: Date, minAgeSeconds = 3600): Promise<PonsHighlights> {
  const since = new Date(now.getTime() - DAY_MS)
  const busy = await db
    .select({ token: ponsTrades.token, n: count() })
    .from(ponsTrades)
    .where(gte(ponsTrades.at, since))
    .groupBy(ponsTrades.token)
    .orderBy(desc(count()))
    .limit(25)

  // "Launch": launched in the last 24 hours (age <= 24 hours), not an old token that happens to be busy; and age >= 1 hour.
  const launches: PonsHighlights['launches'] = []
  for (const row of busy) {
    const f = await loadTokenFacts(db, row.token, now)
    if (!f || f.ageSeconds < minAgeSeconds || f.ageSeconds * 1000 > DAY_MS) continue
    launches.push({ ...f, trades24h: Number(row.n) })
    if (launches.length === PULSE_CANDIDATES) break
  }

  const grads = await db.select().from(ponsTokens).where(gte(ponsTokens.graduatedAt, since)).orderBy(desc(ponsTokens.graduatedAt)).limit(PULSE_CANDIDATES * 2)
  const graduated: TokenFacts[] = []
  for (const g of grads) {
    const f = await loadTokenFacts(db, g.address, now)
    if (f && f.ageSeconds >= minAgeSeconds) graduated.push(f)
    if (graduated.length === PULSE_CANDIDATES) break
  }
  return { top: launches[0] ?? null, launches, graduated }
}

export interface WhaleSummary {
  count: number
  /** Whole tokens (without decimals) moved, computed from bigint. */
  totalTokens: string
}

/** Summary of whale transfers of a token since `since` (from the indexer). Null when there are none. */
export async function loadWhaleSummary(db: Db, token: string, since: Date): Promise<WhaleSummary | null> {
  const rows = await db
    .select({ amount: whaleTransfers.amount, decimals: whaleTransfers.decimals })
    .from(whaleTransfers)
    .where(and(sameAddress(whaleTransfers.token, token), gte(whaleTransfers.at, since)))
  if (rows.length === 0) return null
  const total = rows.reduce((a, r) => a + BigInt(r.amount) / 10n ** BigInt(r.decimals), 0n)
  return { count: rows.length, totalTokens: total.toString() }
}

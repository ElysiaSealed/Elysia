import { and, eq, isNull } from 'drizzle-orm'
import { getAddress } from 'viem'
import { ponsTokens, ponsTrades, type createDb } from '@elysia/db'

type Db = ReturnType<typeof createDb>['db']

/** Decoded Pons logs (minimal shape, so they are easy to test without RPC). */
export type PonsLog =
  | {
      eventName: 'TokenLaunched'
      args: { token: string; curve: string; deployer: string; pairToken: string }
      blockNumber: bigint
      logIndex: number
      transactionHash: string
    }
  | {
      eventName: 'CurveBuy'
      args: { buyer: string; quoteIn: bigint; tokensOut: bigint }
      address: string
      blockNumber: bigint
      logIndex: number
      transactionHash: string
    }
  | {
      eventName: 'CurveCompleted'
      args: { token: string }
      address: string
      blockNumber: bigint
      logIndex: number
      transactionHash: string
    }
  | {
      eventName: 'CurveSell'
      args: { seller: string; tokensIn: bigint; quoteOut: bigint }
      address: string
      blockNumber: bigint
      logIndex: number
      transactionHash: string
    }

export interface TokenMeta {
  name: string | null
  symbol: string | null
  creatorTaxBps: number | null
  pairDecimals: number
}

export interface ProcessDeps {
  db: Db
  /** On-chain metadata; a failed read -> null (never guess). */
  readMeta(token: string, curve: string, pairToken: string): Promise<TokenMeta>
  blockTime(blockNumber: bigint): Promise<Date>
  /** Creator tax threshold (bps) above which a token gets a red flag. */
  highCreatorTaxBps: number
}

export const HIGH_CREATOR_TAX_FLAG = 'High creator tax'

export const HOLDERS_CONCENTRATED_FLAG = 'Holders concentrated'

export function redFlagsFor(creatorTaxBps: number | null, highCreatorTaxBps: number): string[] {
  return creatorTaxBps !== null && creatorTaxBps > highCreatorTaxBps ? [HIGH_CREATOR_TAX_FLAG] : []
}

/** All red flags of a token: high creator tax and/or one holder (outside curve and pool) with at least concentratedBps of total supply. */
export function computeRedFlags(
  t: { creatorTaxBps: number | null; topHolderShareBps: number | null },
  cfg: { highCreatorTaxBps: number; concentratedBps: number },
): string[] {
  const flags = redFlagsFor(t.creatorTaxBps, cfg.highCreatorTaxBps)
  if (t.topHolderShareBps !== null && t.topHolderShareBps >= cfg.concentratedBps) flags.push(HOLDERS_CONCENTRATED_FLAG)
  return flags
}

const order = (a: PonsLog, b: PonsLog) => (a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1)

/** Idempotent: processing the same log twice does not duplicate rows. */
export async function processLogs(deps: ProcessDeps, logs: PonsLog[]): Promise<{ launches: number; trades: number; graduations: number }> {
  const { db } = deps
  let launches = 0
  let trades = 0
  let graduations = 0
  const decimalsByToken = new Map<string, number>()
  const curveCache = new Map<string, { address: string; pairToken: string | null } | null>()

  for (const log of [...logs].sort(order)) {
    const at = await deps.blockTime(log.blockNumber)
    const id = `${log.transactionHash}-${log.logIndex}`

    if (log.eventName === 'TokenLaunched') {
      const { token, curve, deployer, pairToken } = log.args
      const meta = await deps.readMeta(token, curve, pairToken)
      const address = getAddress(token)
      decimalsByToken.set(address, meta.pairDecimals)
      const inserted = await db
        .insert(ponsTokens)
        .values({
          address,
          curve: curve.toLowerCase(),
          pairToken: getAddress(pairToken),
          creator: getAddress(deployer),
          name: meta.name,
          symbol: meta.symbol,
          launchedAt: at,
          creatorTaxBps: meta.creatorTaxBps,
          redFlags: redFlagsFor(meta.creatorTaxBps, deps.highCreatorTaxBps),
          blockNumber: log.blockNumber,
        })
        .onConflictDoNothing()
        .returning({ address: ponsTokens.address })
      launches += inserted.length
      curveCache.delete(curve.toLowerCase()) // a new curve is known: do not reuse an old "not found" result
      continue
    }

    // Cache per call: one chunk can hold thousands of trades from the same curve; only the used columns are read.
    const curveKey = log.address.toLowerCase()
    let row = curveCache.get(curveKey)
    if (row === undefined) {
      row = (await db.select({ address: ponsTokens.address, pairToken: ponsTokens.pairToken }).from(ponsTokens).where(eq(ponsTokens.curve, curveKey)))[0] ?? null
      curveCache.set(curveKey, row)
    }
    if (!row) continue // not a Pons curve we know (an event with the same signature from another contract)

    if (log.eventName === 'CurveCompleted') {
      // Graduation: the curve reached the threshold. Time = the event block; an existing record is not overwritten.
      const done = await db
        .update(ponsTokens)
        .set({ graduatedAt: at })
        .where(and(eq(ponsTokens.address, row.address), isNull(ponsTokens.graduatedAt)))
        .returning({ address: ponsTokens.address })
      graduations += done.length
      continue
    }

    let quoteDecimals = decimalsByToken.get(row.address)
    if (quoteDecimals === undefined && row.pairToken) {
      quoteDecimals = (await deps.readMeta(row.address, log.address, row.pairToken)).pairDecimals
      decimalsByToken.set(row.address, quoteDecimals)
    }

    const buy = log.eventName === 'CurveBuy'
    const inserted = await db
      .insert(ponsTrades)
      .values({
        id,
        token: row.address,
        trader: getAddress(buy ? log.args.buyer : log.args.seller),
        side: buy ? 'buy' : 'sell',
        tokenAmount: (buy ? log.args.tokensOut : log.args.tokensIn).toString(),
        quoteAmount: (buy ? log.args.quoteIn : log.args.quoteOut).toString(),
        quoteDecimals: quoteDecimals ?? 18,
        at,
        blockNumber: log.blockNumber,
      })
      .onConflictDoNothing()
      .returning({ id: ponsTrades.id })
    trades += inserted.length
  }
  return { launches, trades, graduations }
}

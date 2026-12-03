import { randomBytes } from 'node:crypto'
import { and, eq, lt, sql } from 'drizzle-orm'
import type { Hex } from 'viem'
import { proPayments, proSubscriptions, telegramLinkCodes, telegramLinks } from '@elysia/db'
import type { MeResponse } from '@elysia/api-client'
import type { Db } from './app'
import { verifyUsdgPayment, type AskConfig } from './ask'

export interface ProConfig {
  /** On-chain USDG payment; `minAmount` = the price of one period (7 USDG = 7_000_000). */
  payment: AskConfig
  /** Length of one period (30 days). */
  days: number
  /** Chain where USDG lives, to build the transfer in the wallet. */
  chainId: number
  currency?: 'USDG' | 'USDC'
  /** Network data to add it to a wallet (wallet_addEthereumChain). */
  chain?: { name: string; rpcUrl: string; explorerUrl: string }
  /** Telegram bot username without @. Empty = Telegram link disabled. */
  telegramBot?: string
  /** How often the alert stream polls the database (ms). */
  alertPollMs?: number
  /** SSE heartbeat interval (ms), so a proxy does not drop an idle connection. */
  heartbeatMs?: number
}

export const LINK_CODE_TTL_MS = 10 * 60_000

export async function proStatus(db: Db, address: string, now: Date): Promise<MeResponse['pro']> {
  const [sub] = await db.select().from(proSubscriptions).where(eq(proSubscriptions.address, address))
  const [link] = await db.select({ a: telegramLinks.address }).from(telegramLinks).where(eq(telegramLinks.address, address))
  return {
    active: sub ? sub.expiresAt.getTime() > now.getTime() : false,
    expiresAt: sub ? sub.expiresAt.toISOString() : null,
    telegramLinked: Boolean(link),
  }
}

export type SubscribeResult =
  | { ok: true; expiresAt: Date; addedDays: number }
  | { ok: false; status: 402 | 403 | 409; error: string }

/**
 * A valid payment = a USDG transfer to the recipient in a successful tx, value >= price, sent by the session address.
 * Paying a multiple of the price grants that many periods. The expiry extends from the end of a still running period.
 */
export async function subscribe(db: Db, cfg: ProConfig, address: string, txHash: string, now: Date): Promise<SubscribeResult> {
  const hash = txHash.toLowerCase()
  const [used] = await db.select({ h: proPayments.txHash }).from(proPayments).where(eq(proPayments.txHash, hash))
  if (used) return { ok: false, status: 409, error: 'payment_already_used' }

  const pay = await verifyUsdgPayment(cfg.payment, txHash as Hex)
  if (!pay.ok) return { ok: false, status: 402, error: pay.reason }
  // A payment belongs to its sender: this stops others from claiming a tx that is not theirs.
  if (pay.payer.toLowerCase() !== address.toLowerCase()) return { ok: false, status: 403, error: 'payer_mismatch' }

  const periods = Number(pay.amount / cfg.payment.minAmount)
  const addedDays = periods * cfg.days

  return db.transaction(async (tx) => {
    const claimed = await tx
      .insert(proPayments)
      .values({ txHash: hash, payer: pay.payer, amount: pay.amount.toString(), days: addedDays })
      .onConflictDoNothing()
      .returning({ h: proPayments.txHash })
    if (claimed.length === 0) return { ok: false as const, status: 409 as const, error: 'payment_already_used' }

    const nowIso = now.toISOString()
    const [row] = await tx
      .insert(proSubscriptions)
      .values({ address, expiresAt: sql`${nowIso}::timestamptz + make_interval(days => ${addedDays})` })
      .onConflictDoUpdate({
        target: proSubscriptions.address,
        set: {
          expiresAt: sql`greatest(${proSubscriptions.expiresAt}, ${nowIso}::timestamptz) + make_interval(days => ${addedDays})`,
          updatedAt: now,
        },
      })
      .returning({ expiresAt: proSubscriptions.expiresAt })
    return { ok: true as const, expiresAt: row!.expiresAt, addedDays }
  })
}

/** Single-use Telegram link code. Old codes of the same address and expired codes are removed. */
export async function createLinkCode(db: Db, address: string, now: Date) {
  await db.delete(telegramLinkCodes).where(lt(telegramLinkCodes.expiresAt, now))
  await db.delete(telegramLinkCodes).where(eq(telegramLinkCodes.address, address))
  const code = randomBytes(12).toString('hex')
  const expiresAt = new Date(now.getTime() + LINK_CODE_TTL_MS)
  await db.insert(telegramLinkCodes).values({ code, address, expiresAt })
  return { code, expiresAt }
}

export async function unlinkTelegram(db: Db, address: string): Promise<void> {
  await db.delete(telegramLinks).where(eq(telegramLinks.address, address))
  await db.delete(telegramLinkCodes).where(and(eq(telegramLinkCodes.address, address)))
}

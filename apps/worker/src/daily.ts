import { desc, eq, gte } from 'drizzle-orm'
import { postQueue, predictions, riskguardLog } from '@elysia/db'
import { evaluate, toLogEntry, type RiskGuardInput } from '@elysia/riskguard'
import { CANDLE_SECONDS } from '@elysia/shared'
import type { PredictionCandidate } from '../prompts/persona'
import { PRICE_COIN, PRICE_DECIMALS } from './candles'
import { NoDataError, commitPrediction, draftPrediction, generatePredictionDraft, queuePredictionPost, type CycleDeps } from './cycle'
import type { LlmClient } from './llm'
import { formatUsd } from './oracle'

export interface DailyConfig {
  /** Earliest UTC hour (0-23) at which the Prediction of the Day is created. */
  hourUtc: number
  /** Cap on draft attempts per UTC day (draft blocked by RiskGuard or LLM failure). */
  maxAttemptsPerDay: number
  /** Minimum gap between attempts (ms), so failures do not burn LLM tokens every loop. */
  minRetryMs: number
}

export interface DailyState {
  day: string
  attempts: number
  lastAttemptAt: number
}

export interface DailyDeps {
  cycle: CycleDeps
  llm: LlmClient
  cfg: DailyConfig
  state: DailyState
}

export type DailyStep = 'not_yet' | 'idle' | 'no_data' | 'blocked' | 'retry_later' | 'limit' | 'queued'

export const newDailyState = (): DailyState => ({ day: '', attempts: 0, lastAttemptAt: 0 })

/**
 * The HYPE candidate: the open of the current hourly candle and its change from 24 hours earlier, from the same source
 * that scores the reveal. A missing current price gives no candidate; a missing older price only drops the change.
 */
async function priceCandidates(cycle: CycleDeps): Promise<PredictionCandidate[]> {
  const asset = await cycle.ledger.asset()
  const hour = ((await cycle.ledger.chainTime()) / CANDLE_SECONDS) * CANDLE_SECONDS
  const price = await cycle.candles.open(hour).catch(() => null)
  if (price === null) return []
  const before = await cycle.candles.open(hour - 24n * CANDLE_SECONDS).catch(() => null)
  return [
    {
      symbol: PRICE_COIN,
      asset,
      oraclePrice: `$${formatUsd(price, PRICE_DECIMALS)}`,
      ...(before ? { change24h: { bps: Number(((price - before) * 10_000n) / before), windowHours: 24 } } : {}),
    },
  ]
}

/**
 * One Prediction of the Day per UTC day. Idempotent per loop (safe to call every minute), in this order: price data ->
 * LLM -> RiskGuard -> confirmed commit -> approval queue. A draft is stored only AFTER RiskGuard passes, so nothing is
 * committed on-chain that may not be posted.
 */
export async function runDailyPrediction(d: DailyDeps, now = new Date()): Promise<DailyStep> {
  const { db } = d.cycle
  if (now.getUTCHours() < d.cfg.hourUtc) return 'not_yet'

  const day = now.toISOString().slice(0, 10)
  if (d.state.day !== day) Object.assign(d.state, { day, attempts: 0, lastAttemptAt: 0 })
  const dayStart = new Date(`${day}T00:00:00.000Z`)

  // Resume today's prediction if it exists (e.g. the process died after the draft or the commit).
  const [today] = await db.select().from(predictions).where(gte(predictions.createdAt, dayStart)).orderBy(desc(predictions.createdAt)).limit(1)
  if (today) {
    if (today.status === 'draft') await commitPrediction(d.cycle, today.id)
    const [row] = await db.select().from(predictions).where(eq(predictions.id, today.id))
    if (row?.status === 'committed') {
      const [queued] = await db.select({ id: postQueue.id }).from(postQueue).where(eq(postQueue.predictionId, today.id)).limit(1)
      if (!queued) {
        await queuePredictionPost(d.cycle, today.id)
        return 'queued'
      }
    }
    return 'idle'
  }

  if (d.state.attempts >= d.cfg.maxAttemptsPerDay) return 'limit'
  if (now.getTime() - d.state.lastAttemptAt < d.cfg.minRetryMs) return 'retry_later'
  d.state.attempts++
  d.state.lastAttemptAt = now.getTime()

  let draft
  try {
    draft = await generatePredictionDraft(d.llm, db, await priceCandidates(d.cycle))
  } catch (e) {
    if (e instanceof NoDataError) return 'no_data'
    throw e
  }

  const input: RiskGuardInput = { type: 'prediction', text: draft.text, tokens: [], dataComplete: true, facts: draft.facts }
  const decision = evaluate(input)
  if (!decision.allowed) {
    await db.insert(riskguardLog).values(toLogEntry(input, decision))
    return 'blocked'
  }

  const { id } = await draftPrediction(d.cycle, draft)
  await commitPrediction(d.cycle, id)
  await queuePredictionPost(d.cycle, id)
  return 'queued'
}

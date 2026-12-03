import { and, count, desc, eq, gte, inArray, lte } from 'drizzle-orm'
import type { Address, Hex } from 'viem'
import { costLog, postQueue, predictions } from '@elysia/db'
import { candleTimes, computePredictionHash, DIRECTION, REVEAL_WINDOW_SECONDS, type Direction } from '@elysia/shared'
import { PERSONA_SYSTEM, buildPredictionPrompt, candidateFacts, type PredictionCandidate } from '../prompts/persona'
import { z } from 'zod'
import type { CandleSource } from './candles'
import { decryptJson, encryptJson, randomSalt } from './crypto'
import type { LedgerClient } from './ledger'
import { generateStructured, type LlmClient, type Usage } from './llm'
import { mirrorToBackup, type Notifier } from './telegram'
import { XApiError, type XClient } from './x'
import { PipelineError, dueForPublish, enqueuePost, type Db, type EnqueueResult, type PostMode } from './queue'

/** Whole hours, as required by ElysiaLedger. */
export const PREDICTION_HORIZON_SECONDS = 24 * 3600
const HORIZON_HOURS = PREDICTION_HORIZON_SECONDS / 3600
/** Wait after the end time before reading its candle, so the candle surely exists. */
export const REVEAL_DELAY_SECONDS = 180

export interface CycleDeps {
  db: Db
  ledger: LedgerClient
  /** HYPE price candles used to score a reveal. */
  candles: CandleSource
  /** 32-byte hex key that encrypts the preimage (env PREIMAGE_KEY). */
  encKey: string
  mode: PostMode
  /** Public backup channel (Telegram), used together with public posts. Optional. */
  backup?: Notifier
  /** X publishing policy. Without it live posts are never published (dry still runs). */
  publish?: PublishPolicy
}

/** What the publisher needs. No ledger: data posts (pulse, reports) can be published without commit/reveal. */
export type PublishDeps = Pick<CycleDeps, 'db' | 'backup' | 'publish'>

export interface PublishPolicy {
  /** X client. Absent = Telegram-only publishing (X_POST_ENABLED=false): posts go to the public Telegram channel and nothing calls X. */
  x?: XClient
  /** Lifetime cap on live posts in this database; 0 = none. The publisher stops by itself once reached. */
  liveCap: number
  /** Minimum gap between live posts (ms), e.g. 30 minutes. */
  minGapMs: number
  /** Post kinds allowed on X; empty or unset = all. */
  kinds?: string[]
  /** Live posts created longer ago than this are rejected instead of sent (missed posts are not replayed). Unset = no expiry. */
  maxAgeMs?: number
  /** Set by the publisher when X refuses the account; nothing is sent until the worker restarts. */
  halted?: boolean
}

interface Preimage {
  text: string
  asset: Address
  direction: Direction
  horizon: number
  salt: Hex
  /** Tool-result facts for the RiskGuard number check (not part of the hash). */
  facts?: string[]
}

// ----------------------------------------------------------------------- biaya

export async function recordLlmCosts(db: Db, usages: Usage[]): Promise<void> {
  if (usages.length === 0) return
  await db.insert(costLog).values(
    usages.map((u) => ({
      category: 'llm' as const,
      ref: u.model,
      tokensIn: u.tokensIn,
      tokensOut: u.tokensOut,
      usdMicros: u.usdMicros,
    })),
  )
}

// -------------------------------------------------------------------- generate

const draftSchema = z.object({
  symbol: z.string(),
  direction: z.enum(['up', 'down']),
  text: z.string().min(10).max(280),
})

export class NoDataError extends PipelineError {}

/** The LLM calls a direction from the price data. No data means no prediction ("we do not know"). */
export async function generatePredictionDraft(llm: LlmClient, db: Db, candidates: readonly PredictionCandidate[]) {
  if (candidates.length === 0) throw new NoDataError('no price data; no prediction today')
  const { value, usages } = await generateStructured(llm, draftSchema, {
    tier: 'small',
    system: PERSONA_SYSTEM,
    user: buildPredictionPrompt(candidates, HORIZON_HOURS),
  })
  await recordLlmCosts(db, usages)
  const chosen = candidates.find((c) => c.symbol === value.symbol)
  if (!chosen) throw new PipelineError(`LLM chose a symbol outside the data: ${value.symbol}`)
  return {
    asset: chosen.asset,
    direction: DIRECTION[value.direction === 'up' ? 'UP' : 'DOWN'],
    text: value.text,
    facts: candidateFacts(chosen, HORIZON_HOURS),
  }
}

// ----------------------------------------------------------------------- draft

/** Store a prediction as a draft. The random salt is created here and only ever stored encrypted. */
export async function draftPrediction(
  deps: CycleDeps,
  p: { text: string; asset: Address; direction: Direction; horizon?: number; facts?: string[] },
): Promise<{ id: number; hash: Hex }> {
  const preimage: Preimage = {
    text: p.text,
    asset: p.asset,
    direction: p.direction,
    horizon: p.horizon ?? PREDICTION_HORIZON_SECONDS,
    salt: randomSalt(),
    ...(p.facts ? { facts: p.facts } : {}),
  }
  const hash = computePredictionHash(preimage)
  const [row] = await deps.db
    .insert(predictions)
    .values({ hash, preimageEncrypted: encryptJson(deps.encKey, preimage), status: 'draft' })
    .returning({ id: predictions.id })
  return { id: row!.id, hash }
}

// ---------------------------------------------------------------------- commit

/**
 * On-chain commit; the status becomes 'committed' only after the tx is confirmed and its hash stored.
 * A hash that is already on-chain is adopted, never sent twice.
 */
export async function commitPrediction(deps: CycleDeps, id: number): Promise<void> {
  const [pred] = await deps.db.select().from(predictions).where(eq(predictions.id, id))
  if (!pred) throw new PipelineError(`prediction ${id} does not exist`)
  if (pred.status !== 'draft') throw new PipelineError(`prediction ${id} already has status ${pred.status}`)
  const preimage = decryptJson<Preimage>(deps.encKey, pred.preimageEncrypted)

  const res = (await deps.ledger.findCommit(pred.hash as Hex)) ?? (await deps.ledger.commit(pred.hash as Hex, preimage.horizon))
  await recordCommit(deps, id, res, preimage.horizon)
}

async function recordCommit(deps: CycleDeps, id: number, res: { ledgerId: number; txHash: Hex; committedAt: bigint }, horizon: number): Promise<void> {
  await deps.db
    .update(predictions)
    .set({
      status: 'committed',
      ledgerId: res.ledgerId,
      commitTxHash: res.txHash,
      committedAt: new Date(Number(res.committedAt) * 1000),
      maturesAt: new Date(Number(candleTimes(res.committedAt, horizon).endAt) * 1000),
    })
    .where(eq(predictions.id, id))
}

/**
 * Drafts whose commit did reach the chain (receipt timeout, restart) are recorded, including those from earlier days.
 * Nothing is sent here. Drafts older than the longest time a daily call can still be revealed are left alone.
 */
export async function recoverCommits(deps: CycleDeps, now: number): Promise<number[]> {
  const since = new Date((now - PREDICTION_HORIZON_SECONDS - REVEAL_WINDOW_SECONDS) * 1000)
  const drafts = await deps.db
    .select({ id: predictions.id, hash: predictions.hash, preimageEncrypted: predictions.preimageEncrypted })
    .from(predictions)
    .where(and(eq(predictions.status, 'draft'), gte(predictions.createdAt, since)))

  const recovered: number[] = []
  for (const draft of drafts) {
    try {
      const res = await deps.ledger.findCommit(draft.hash as Hex)
      if (!res) continue
      await recordCommit(deps, draft.id, res, decryptJson<Preimage>(deps.encKey, draft.preimageEncrypted).horizon)
      recovered.push(draft.id)
    } catch (e) {
      console.error(`worker: commit recovery of prediction ${draft.id} failed (will retry): ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  return recovered
}

// ---------------------------------------------------------------------- antrian

/** Queue the prediction text (RiskGuard and the commit check run in enqueuePost). */
export async function queuePredictionPost(deps: CycleDeps, id: number): Promise<EnqueueResult> {
  const [pred] = await deps.db.select().from(predictions).where(eq(predictions.id, id))
  if (!pred) throw new PipelineError(`prediction ${id} does not exist`)
  const { text, facts } = decryptJson<Preimage>(deps.encKey, pred.preimageEncrypted)
  return enqueuePost(deps.db, {
    kind: 'prediction',
    mode: deps.mode,
    predictionId: id,
    input: { type: 'prediction', text, tokens: [], dataComplete: true, ...(facts ? { facts } : {}) },
  })
}

// --------------------------------------------------------------------- publisher

/** X API cost per post without a link: about $0.015. */
const X_POST_COST_USD_MICROS = 15_000n

/**
 * Publish approved posts that are due.
 * Dry mode: log and mark posted. Live mode: only when a publishing policy exists and every guard passes: the live cap
 * (`liveCap`) is not reached, the minimum gap has passed and the post kind is allowed.
 * A post is claimed (status posted) BEFORE it is sent to X, so a restart or a second process never sends it twice.
 */
export async function publishDue(deps: PublishDeps, now = new Date()): Promise<number[]> {
  const due = await dueForPublish(deps.db, now)
  const published: number[] = []
  for (const post of due) {
    if (post.mode === 'live') {
      const policy = deps.publish
      if (!policy) continue // no X credentials: live posts wait instead of failing the loop
      // Runs before the cap, gap and kind checks, so a paused publisher still drops stale posts.
      if (policy.maxAgeMs !== undefined && now.getTime() - post.createdAt.getTime() > policy.maxAgeMs) {
        await deps.db
          .update(postQueue)
          .set({ status: 'rejected' })
          .where(and(eq(postQueue.id, post.id), eq(postQueue.status, 'approved')))
        console.log(`[x:live] post #${post.id} (${post.kind}) expired, not sent`)
        continue
      }
      if (policy.halted) continue
      if (!policy.x && !deps.backup) continue // Telegram-only and no channel configured: keep the post queued instead of dropping it
      if (policy.kinds && policy.kinds.length > 0 && !policy.kinds.includes(post.kind)) continue
      const livePosted = await deps.db.select({ n: count() }).from(postQueue).where(and(eq(postQueue.mode, 'live'), eq(postQueue.status, 'posted')))
      if (Number(livePosted[0]?.n ?? 0) >= policy.liveCap) break // cap reached: the publisher stops until the cap is raised
      const [last] = await deps.db
        .select({ at: postQueue.postedAt })
        .from(postQueue)
        .where(and(eq(postQueue.mode, 'live'), eq(postQueue.status, 'posted')))
        .orderBy(desc(postQueue.postedAt))
        .limit(1)
      if (last?.at && now.getTime() - last.at.getTime() < policy.minGapMs) break

      const claimed = await deps.db
        .update(postQueue)
        .set({ status: 'posted', postedAt: now, externalId: 'claimed' })
        .where(and(eq(postQueue.id, post.id), eq(postQueue.status, 'approved')))
        .returning({ id: postQueue.id })
      if (claimed.length === 0) continue
      try {
        if (policy.x) {
          const sent = await policy.x.post(post.content, post.replyTo ? { replyTo: post.replyTo } : {})
          await deps.db.update(postQueue).set({ externalId: sent.id }).where(eq(postQueue.id, post.id))
          await deps.db.insert(costLog).values({ category: 'x_api', ref: 'post', usdMicros: X_POST_COST_USD_MICROS })
          console.log(`[x:live] post #${post.id} (${post.kind}) published: ${sent.id}`)
        } else {
          await deps.db.update(postQueue).set({ externalId: `tg-${post.id}` }).where(eq(postQueue.id, post.id))
          console.log(`[telegram:live] post #${post.id} (${post.kind}) sent to the public channel only (X disabled)`)
        }
      } catch (err) {
        const retryable = err instanceof XApiError && err.retryable
        // Temporary: put it back and retry next loop. Permanent: reject so it is not retried forever.
        await deps.db
          .update(postQueue)
          .set(retryable ? { status: 'approved', postedAt: null, externalId: null } : { status: 'rejected', externalId: null })
          .where(eq(postQueue.id, post.id))
        console.error(`[x:live] post #${post.id} failed${retryable ? ' (will retry)' : ' (rejected, not retried)'}: ${err instanceof Error ? err.message : String(err)}`)
        if (err instanceof XApiError && err.accountBlocked) {
          policy.halted = true
          console.error('[x:live] publisher halted: X refused the account. Fix the account, then restart the worker.')
        }
        break
      }
    } else {
      console.log(`[x:dry] post #${post.id} (${post.kind}): ${post.content}`)
      await deps.db
        .update(postQueue)
        .set({ status: 'posted', postedAt: now, externalId: `dry-${post.id}` })
        .where(and(eq(postQueue.id, post.id), eq(postQueue.status, 'approved')))
      await deps.db.insert(costLog).values({ category: 'x_api', ref: 'post:dry', usdMicros: 0n })
    }
    if (post.predictionId !== null) {
      await deps.db
        .update(predictions)
        .set({ status: 'posted' })
        .where(and(eq(predictions.id, post.predictionId), eq(predictions.status, 'committed')))
    }
    await mirrorToBackup({ mode: post.mode, ...(deps.backup ? { notifier: deps.backup } : {}) }, post.content)
    published.push(post.id)
  }
  return published
}

// ------------------------------------------------------------------------ reveal

/**
 * Reveal every matured prediction by chain time, with the opens of its start and end candles; the contract scores it.
 * After REVEAL_WINDOW the contract refuses, so an expired prediction stays committed and unrevealed in public.
 * One failure does not block the others; it is retried next loop.
 * A reveal that is already on-chain but missing here is recorded from the chain, also shortly after the window.
 */
export async function revealMatured(deps: CycleDeps): Promise<number[]> {
  const now = Number(await deps.ledger.chainTime())
  await recoverCommits(deps, now)
  const rows = await deps.db
    .select()
    .from(predictions)
    .where(
      and(
        inArray(predictions.status, ['committed', 'posted']),
        lte(predictions.maturesAt, new Date((now - REVEAL_DELAY_SECONDS) * 1000)),
        gte(predictions.maturesAt, new Date((now - 2 * REVEAL_WINDOW_SECONDS) * 1000)),
      ),
    )

  const revealed: number[] = []
  for (const pred of rows) {
    if (pred.ledgerId === null || !pred.committedAt) continue
    try {
      const pre = decryptJson<Preimage>(deps.encKey, pred.preimageEncrypted)
      let res = await deps.ledger.findReveal(pred.ledgerId)
      if (!res) {
        if (now - pred.maturesAt!.getTime() / 1000 > REVEAL_WINDOW_SECONDS) continue // the contract refuses it now
        const { startAt, endAt } = candleTimes(BigInt(Math.floor(pred.committedAt.getTime() / 1000)), pre.horizon)
        const startPrice = await deps.candles.open(startAt)
        const endPrice = await deps.candles.open(endAt)
        const sent = await deps.ledger.reveal({ ledgerId: pred.ledgerId, text: pre.text, direction: pre.direction, salt: pre.salt, startPrice, endPrice })
        res = { ...sent, startPrice, endPrice }
      }
      await deps.db
        .update(predictions)
        .set({
          status: 'revealed',
          revealedText: pre.text,
          revealedAsset: pre.asset,
          revealedDirection: pre.direction,
          revealTxHash: res.txHash,
          revealedAt: new Date(),
          startPrice: res.startPrice.toString(),
          endPrice: res.endPrice.toString(),
          won: res.won,
          returnBps: Number(res.returnBps),
        })
        .where(eq(predictions.id, pred.id))
      revealed.push(pred.id)
    } catch (e) {
      console.error(`worker: reveal of prediction ${pred.id} failed (will retry): ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  return revealed
}

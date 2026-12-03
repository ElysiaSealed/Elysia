import { and, eq, gte } from 'drizzle-orm'
import { z } from 'zod'
import { postQueue } from '@elysia/db'
import { REPORT_SYSTEM, buildGraduationPrompt, buildLaunchPrompt, buildPonsPrompt, buildSummaryPrompt, graduationFacts, launchFacts, ponsFacts, summaryFacts, type PonsReportData, type StockSummaryItem } from '../prompts/reports'
import { recordLlmCosts } from './cycle'
import { DAY_MS, loadPonsHighlights, loadWhaleSummary, type TokenFacts } from './facts'
import { MAX_PLAUSIBLE_GAP_BPS, dexGapBps, type DexSource } from './dex'
import { generateStructured, type LlmClient } from './llm'
import { DEFAULT_MAX_STALE_SECONDS, formatUsd, priceChange, type FeedHistory, type OracleAsset } from './oracle'
import { enqueuePost, type Db, type PostMode } from './queue'

export interface ReportConfig {
  /** Earliest UTC hour for the Stock Token summary. */
  summaryHourUtc: number
  /** Earliest UTC hour for the Pons V2 report. */
  ponsHourUtc: number
  /** Stock Tokens to summarise (Chainlink feeds read from the oracle RPC, usually mainnet). */
  stockAssets: readonly OracleAsset[]
  /** Attempt limit per kind per UTC day (draft rejected by RiskGuard or LLM failure). */
  maxAttemptsPerDay: number
  /** Minimum gap between attempts (ms), so failures do not burn LLM tokens every cycle. */
  minRetryMs: number
}

export interface ReportDeps {
  db: Db
  llm: LlmClient
  mode: PostMode
  history: FeedHistory
  /** DEX price for the gap against the oracle (optional; without it the summary does not discuss the DEX). */
  dex?: DexSource
  cfg: ReportConfig
  /** Time of the last attempt per kind (in memory). */
  state: Map<string, number>
}

export type ReportStep = 'not_yet' | 'done' | 'limit' | 'retry_later' | 'no_data' | 'blocked' | 'queued' | 'error'

export interface Built {
  text: string
  facts: string[]
  tokens: { address: string; ageSeconds: number }[]
}

const textSchema = z.object({ text: z.string().min(10).max(280) })

async function writeText(d: ReportDeps, user: string): Promise<string> {
  const { value, usages } = await generateStructured(d.llm, textSchema, { tier: 'small', system: REPORT_SYSTEM, user })
  await recordLlmCosts(d.db, usages)
  return value.text
}

/**
 * One report per kind per UTC day. Required order: data -> LLM -> RiskGuard (in enqueuePost) -> approval queue.
 * Idempotent and safe to call every cycle: a post rejected by RiskGuard does not count as done (it may be retried, with a limit).
 */
async function runOnce(d: ReportDeps, kind: string, hourUtc: number, now: Date, build: () => Promise<Built | null>): Promise<ReportStep> {
  if (now.getUTCHours() < hourUtc) return 'not_yet'
  const dayStart = new Date(`${now.toISOString().slice(0, 10)}T00:00:00.000Z`)
  const rows = await d.db
    .select({ status: postQueue.status })
    .from(postQueue)
    .where(and(eq(postQueue.kind, kind), gte(postQueue.createdAt, dayStart)))
  if (rows.some((r) => r.status !== 'rejected')) return 'done'
  if (rows.length >= d.cfg.maxAttemptsPerDay) return 'limit'
  if (now.getTime() - (d.state.get(kind) ?? 0) < d.cfg.minRetryMs) return 'retry_later'
  d.state.set(kind, now.getTime())

  const built = await build()
  if (!built) return 'no_data'
  const r = await enqueuePost(d.db, {
    kind,
    mode: d.mode,
    now,
    input: { type: 'daily_summary', text: built.text, tokens: built.tokens, dataComplete: true, facts: built.facts },
  })
  return r.status === 'rejected' ? 'blocked' : 'queued'
}

/** DEX vs oracle gap. Failure, no deep enough pool, or an implausible gap (> 20%) = null: not discussed. */
async function dexFor(d: ReportDeps, a: OracleAsset, oracle: { answer: bigint; decimals: number }): Promise<{ price: string; gapBps: number } | null> {
  if (!d.dex) return null
  // A DEX failure does not fail the summary, but the reason is logged so it is not silent (no secret data).
  try {
    const q = await d.dex(a.asset)
    if (!q) {
      console.warn(`worker: DEX ${a.symbol}: no deep enough pool or unreadable data; summary without DEX`)
      return null
    }
    const gap = dexGapBps(q.priceE8, oracle.answer, oracle.decimals)
    if (gap === null || Math.abs(gap) > MAX_PLAUSIBLE_GAP_BPS) {
      console.warn(`worker: DEX ${a.symbol}: gap of ${gap} bps is outside the plausible range; dropped`)
      return null
    }
    return { price: `$${formatUsd(q.priceE8, 8)}`, gapBps: gap }
  } catch (e) {
    // viem's short message ("RPC Request failed") hides the cause; include the details and the cause.
    const x = e as { shortMessage?: string; details?: string; message?: string; cause?: { message?: string; status?: number } }
    const detail = [x.shortMessage ?? x.message, x.details, x.cause?.status ? `HTTP ${x.cause.status}` : x.cause?.message].filter(Boolean).join(' | ')
    console.warn(`worker: DEX ${a.symbol} failed: ${detail.slice(0, 240)}`)
    return null
  }
}

/** Stock Token summary: oracle price, change over a ~24 hour window, and whale transfers from the indexer. */
export async function buildSummary(d: ReportDeps, now: Date): Promise<Built | null> {
  const items: StockSummaryItem[] = []
  const nowSec = BigInt(Math.floor(now.getTime() / 1000))
  for (const a of d.cfg.stockAssets) {
    let latest
    try {
      latest = await d.history.latest(a.feed)
    } catch {
      continue // feed failed to read: skipped, never guessed
    }
    if (latest.answer <= 0n || latest.updatedAt === 0n || nowSec - latest.updatedAt > BigInt(DEFAULT_MAX_STALE_SECONDS)) continue
    const change = await priceChange(d.history, a.feed)
    const whales = await loadWhaleSummary(d.db, a.asset, new Date(now.getTime() - DAY_MS))
    const dex = await dexFor(d, a, latest)
    items.push({
      symbol: a.symbol,
      price: `$${formatUsd(latest.answer, latest.decimals)}`,
      change: change ? { bps: change.changeBps, windowHours: change.windowHours } : null,
      whales,
      dex,
    })
  }
  if (items.length === 0) return null
  return { text: await writeText(d, buildSummaryPrompt(items)), facts: summaryFacts(items), tokens: [] }
}

/** Text and facts from already loaded Pons data. Used by the daily report and pulse. */
export async function buildPonsFrom(d: ReportDeps, data: PonsReportData): Promise<Built> {
  const tokens = [...(data.top ? [data.top.token] : []), ...data.graduated].map((t) => ({ address: t.address, ageSeconds: t.ageSeconds }))
  return { text: await writeText(d, buildPonsPrompt(data)), facts: ponsFacts(data), tokens }
}

/** Single-token pulse post: graduation. Discusses that token only. */
export async function buildGraduationFrom(d: ReportDeps, t: TokenFacts): Promise<Built> {
  return { text: await writeText(d, buildGraduationPrompt(t)), facts: graduationFacts(t), tokens: [{ address: t.address, ageSeconds: t.ageSeconds }] }
}

/** Single-token pulse post: most active launch. Discusses that token only. */
export async function buildLaunchFrom(d: ReportDeps, t: TokenFacts, trades24h: number): Promise<Built> {
  return { text: await writeText(d, buildLaunchPrompt(t, trades24h)), facts: launchFacts(t, trades24h), tokens: [{ address: t.address, ageSeconds: t.ageSeconds }] }
}

/** Pons V2 report: most active launch of the last 24 hours (with red flags) and graduations. Tokens under 1 hour old are never discussed. */
async function buildPons(d: ReportDeps, now: Date): Promise<Built | null> {
  const h = await loadPonsHighlights(d.db, now)
  if (!h.top && h.graduated.length === 0) return null
  return buildPonsFrom(d, { top: h.top ? { token: h.top, trades24h: h.top.trades24h } : null, graduated: h.graduated })
}

export async function runDailyReports(d: ReportDeps, now = new Date()): Promise<{ summary: ReportStep; pons: ReportStep }> {
  const guard = async (kind: string, hour: number, build: () => Promise<Built | null>): Promise<ReportStep> => {
    try {
      return await runOnce(d, kind, hour, now, build)
    } catch (e) {
      // One failing report (e.g. LLM) must not stop the others or the worker cycle.
      console.error(`worker: ${kind} report failed:`, e instanceof Error ? e.message : String(e))
      return 'error'
    }
  }
  return {
    summary: await guard('daily_summary', d.cfg.summaryHourUtc, () => buildSummary(d, now)),
    pons: await guard('pons_report', d.cfg.ponsHourUtc, () => buildPons(d, now)),
  }
}

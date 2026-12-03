import { and, count, eq, gte, inArray } from 'drizzle-orm'
import { postQueue } from '@elysia/db'
import { loadPonsHighlights } from './facts'
import { buildGraduationFrom, buildLaunchFrom, buildSummary, type Built, type ReportDeps } from './reports'
import { PUBLIC_POST_DELAY_MS, enqueuePost, lastSlotAt } from './queue'

/** Queue kind for pulse posts. Reaches X only when listed in X_POST_KINDS. */
export const PULSE_KIND = 'pulse'

export interface PulseConfig {
  /** Minimum gap between pulses (ms). Head Dev direction: 30 minutes. */
  intervalMs: number
  /** A Pons token covered by pulse is not covered again within this window. */
  tokenRepeatMs: number
  /** A Stock Token covered by pulse is not covered again within this window. */
  stockRepeatMs: number
  /** Minimum gap between attempts (ms), so failures do not burn LLM tokens every cycle. */
  minRetryMs: number
  /** Repeated failures for one topic within one process: after this many, the topic is skipped. */
  maxFailuresPerTopic: number
  /** Keep equal to X_LIVE_POST_CAP. Live mode: pulses stop being created once the live post cap is reached. */
  liveCap: number
}

export interface PulseDeps {
  /** Report dependencies (db, llm, mode, history, dex, Stock Token assets) are reused; the report state is not used. */
  report: ReportDeps
  cfg: PulseConfig
  state: { lastAttemptAt: number; failures: Map<string, number> }
}

export type PulseStep = 'wait' | 'backlog' | 'cap_reached' | 'retry_later' | 'no_topic' | 'blocked' | 'queued' | 'error'

export const newPulseState = (): PulseDeps['state'] => ({ lastAttemptAt: 0, failures: new Map() })

/** A topic is not covered again for 24 hours, which also spans the 24-hour Pons highlight window. */
export const DEFAULT_PULSE_WINDOWS = { tokenRepeatMs: 24 * 3_600_000, stockRepeatMs: 24 * 3_600_000 }

interface Topic {
  key: string
  /** Symbol that must appear in the text; also used to recognise topics already covered. */
  symbol: string
  windowMs: number
  build: () => Promise<Built | null>
}

const mentions = (text: string, symbol: string) => new RegExp(`\\b${symbol}\\b`, 'i').test(text)

/**
 * At most one pulse post every `intervalMs`, from one real event (Pons graduation, most active launch, then Stock Token
 * price). No new topic = no post. The required order still goes through enqueuePost:
 * data -> LLM -> RiskGuard -> approval queue. Safe to call every cycle.
 *
 * Safeguards: an unpublished pulse (waiting for approval or its slot) holds back the next one, and live mode stops once
 * the live post cap is reached, so the queue does not pile up when nobody approves.
 */
export async function runPulse(d: PulseDeps, now = new Date()): Promise<PulseStep> {
  const { db } = d.report

  if (d.report.mode === 'live' && Number.isFinite(d.cfg.liveCap)) {
    const [posted] = await db.select({ n: count() }).from(postQueue).where(and(eq(postQueue.mode, 'live'), eq(postQueue.status, 'posted')))
    if (Number(posted?.n ?? 0) >= d.cfg.liveCap) return 'cap_reached'
  }

  const [open] = await db
    .select({ id: postQueue.id })
    .from(postQueue)
    .where(and(eq(postQueue.kind, PULSE_KIND), inArray(postQueue.status, ['pending_approval', 'approved'])))
    .limit(1)
  if (open) return 'backlog'

  // The gap is counted from the last slot in the queue (all post kinds), not from the last pulse: a pulse is created 15 minutes
  // before the next slot (intervalMs after the last slot), so public posts stay 30 minutes apart and do not overlap
  // with the prediction or daily summary.
  const lastSlot = await lastSlotAt(db)
  if (lastSlot && now.getTime() < lastSlot.getTime() + d.cfg.intervalMs - PUBLIC_POST_DELAY_MS) return 'wait'
  if (now.getTime() - d.state.lastAttemptAt < d.cfg.minRetryMs) return 'retry_later'

  const widest = Math.max(d.cfg.tokenRepeatMs, d.cfg.stockRepeatMs)
  // Rejected posts count too: a topic that expired, failed or was declined is not replayed.
  const recent = await db
    .select({ content: postQueue.content, at: postQueue.createdAt })
    .from(postQueue)
    .where(and(eq(postQueue.kind, PULSE_KIND), gte(postQueue.createdAt, new Date(now.getTime() - widest))))
  const covered = (t: Topic) => recent.some((r) => now.getTime() - r.at.getTime() < t.windowMs && mentions(r.content, t.symbol))

  const topics: Topic[] = []
  const highlights = await loadPonsHighlights(db, now)
  for (const g of highlights.graduated) {
    if (!g.symbol) continue // unsafe symbol to display: not covered (and cannot be tracked)
    topics.push({
      key: `grad:${g.address}`,
      symbol: g.symbol,
      windowMs: d.cfg.tokenRepeatMs,
      build: () => buildGraduationFrom(d.report, g),
    })
  }
  for (const top of highlights.launches) {
    if (!top.symbol) continue
    topics.push({
      key: `launch:${top.address}`,
      symbol: top.symbol,
      windowMs: d.cfg.tokenRepeatMs,
      build: () => buildLaunchFrom(d.report, top, top.trades24h),
    })
  }
  for (const a of d.report.cfg.stockAssets) {
    topics.push({
      key: `stock:${a.symbol}`,
      symbol: a.symbol,
      windowMs: d.cfg.stockRepeatMs,
      build: () => buildSummary({ ...d.report, cfg: { ...d.report.cfg, stockAssets: [a] } }, now),
    })
  }

  const topic = topics.find((t) => !covered(t) && (d.state.failures.get(t.key) ?? 0) < d.cfg.maxFailuresPerTopic)
  if (!topic) return 'no_topic'

  d.state.lastAttemptAt = now.getTime()
  const fail = (step: PulseStep): PulseStep => {
    d.state.failures.set(topic.key, (d.state.failures.get(topic.key) ?? 0) + 1)
    return step
  }
  try {
    const built = await topic.build()
    if (!built) return fail('no_topic')
    // The covered topic must appear in the text; without it pulse cannot recognise topics already used.
    if (!mentions(built.text, topic.symbol)) return fail('no_topic')
    const r = await enqueuePost(db, {
      kind: PULSE_KIND,
      mode: d.report.mode,
      now,
      input: { type: 'daily_summary', text: built.text, tokens: built.tokens, dataComplete: true, facts: built.facts },
    })
    return r.status === 'rejected' ? fail('blocked') : 'queued'
  } catch (e) {
    console.error(`worker: pulse ${topic.key} failed:`, e instanceof Error ? e.message : String(e))
    return fail('error')
  }
}

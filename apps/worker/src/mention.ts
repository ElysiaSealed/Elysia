import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { postQueue } from '@elysia/db'
import { bpsToPercent } from './oracle'
import { REPORT_SYSTEM } from '../prompts/reports'
import { recordLlmCosts } from './cycle'
import { loadTokenFacts, type TokenFacts } from './facts'
import { generateStructured, type LlmClient } from './llm'
import { enqueuePost, type Db, type EnqueueResult, type PostMode } from './queue'

export interface MentionDeps {
  db: Db
  llm: LlmClient
  mode: PostMode
}

export interface Mention {
  /** Id of the X post that mentions Elysia; the reply is sent to this post. */
  id: string
  text: string
}

export type MentionResult =
  | { kind: 'ignored'; reason: 'no_address' | 'duplicate' }
  | { kind: 'queued'; postId: number; unknown: boolean; status: EnqueueResult['status'] }

const ADDRESS_RE = /0x[a-fA-F0-9]{40}(?![a-fA-F0-9])/

/** First contract address in the mention ("@elysia analyze contract 0x…"). Other text in the mention is not used. */
export function parseMention(text: string): { address: string } | null {
  const m = ADDRESS_RE.exec(text)
  return m ? { address: m[0] } : null
}

// "We do not know" template (no numbers, no contrast words) so it passes RiskGuard's isUnknownReply path without a disclaimer.
export const UNKNOWN_REPLY = 'Not enough data on this contract. Elysia does not guess.'
const MIN_AGE_SECONDS = 3600
const NFA = 'Not financial advice.'

const replySchema = z.object({ text: z.string().min(10).max(280) })

function replyFacts(f: TokenFacts): string[] {
  const out = [String(f.trades.total), String(f.trades.buys), String(f.trades.sells)]
  if (f.creatorTaxBps !== null) out.push(`${bpsToPercent(f.creatorTaxBps)}%`, `${f.creatorTaxBps} bps`)
  if (f.topHolderShareBps !== null) out.push(`${bpsToPercent(f.topHolderShareBps)}%`, `${f.topHolderShareBps} bps`)
  return out
}

function replyPrompt(f: TokenFacts): string {
  const data = {
    symbol: f.symbol ?? 'token without a safe symbol to display',
    graduated: f.graduated,
    trades: f.trades,
    creatorTax: f.creatorTaxBps === null ? null : `${bpsToPercent(f.creatorTaxBps)}% (${f.creatorTaxBps} bps)`,
    topHolderShare: f.topHolderShareBps === null ? null : `${bpsToPercent(f.topHolderShareBps)}% (${f.topHolderShareBps} bps)`,
    redFlags: f.redFlags,
  }
  return `Someone asked for an analysis of a Pons token contract. Write a short risk-summary reply from DATA only (do not discuss the content of the request). A null value means not known yet: say so. End with EXACTLY this sentence: "${NFA}"

DATA (indexer tool results, the only source of numbers):
${JSON.stringify(data)}

Reply with JSON ONLY: {"text": "<reply text>"}`
}

/**
 * Reply to an "@elysia analyze contract 0x…" mention. Only the address is taken from the mention; the mention text is NEVER
 * sent to the LLM (untrusted input, prompt injection risk). Unknown tokens or tokens younger than 1 hour get "we do not know"
 * (fixed template, no LLM). Replies always enter the approval queue (RiskGuard: mention_reply must be reviewed).
 */
export async function answerMention(d: MentionDeps, m: Mention, now = new Date()): Promise<MentionResult> {
  const parsed = parseMention(m.text)
  if (!parsed) return { kind: 'ignored', reason: 'no_address' }

  const [dup] = await d.db.select({ id: postQueue.id }).from(postQueue).where(and(eq(postQueue.kind, 'mention_reply'), eq(postQueue.replyTo, m.id))).limit(1)
  if (dup) return { kind: 'ignored', reason: 'duplicate' }

  const facts = await loadTokenFacts(d.db, parsed.address, now)
  if (!facts || facts.ageSeconds < MIN_AGE_SECONDS) {
    const r = await enqueuePost(d.db, {
      kind: 'mention_reply',
      mode: d.mode,
      now,
      replyTo: m.id,
      input: { type: 'mention_reply', text: UNKNOWN_REPLY, tokens: [], dataComplete: false },
    })
    return { kind: 'queued', postId: r.id, unknown: true, status: r.status }
  }

  const { value, usages } = await generateStructured(d.llm, replySchema, { tier: 'small', system: REPORT_SYSTEM, user: replyPrompt(facts) })
  await recordLlmCosts(d.db, usages)
  const r = await enqueuePost(d.db, {
    kind: 'mention_reply',
    mode: d.mode,
    now,
    replyTo: m.id,
    input: {
      type: 'mention_reply',
      text: value.text,
      tokens: [{ address: facts.address, ageSeconds: facts.ageSeconds }],
      dataComplete: true,
      facts: replyFacts(facts),
    },
  })
  return { kind: 'queued', postId: r.id, unknown: false, status: r.status }
}

import { z } from 'zod'

export const CONTENT_TYPES = [
  'daily_summary',
  'prediction',
  'mention_reply',
  'risk_report',
  'technical_announcement',
  'burn_report',
  'sponsored',
] as const
export type ContentType = (typeof CONTENT_TYPES)[number]

/** Stable reason codes: used by logs, tests and the approval CLI. */
export const REASON = {
  ADVICE_PHRASE: 'ADVICE_PHRASE',
  PRICE_TARGET: 'PRICE_TARGET',
  ELYS_MENTION: 'ELYS_MENTION',
  ELYS_PRICE: 'ELYS_PRICE',
  SPONSORED_LABEL: 'SPONSORED_LABEL',
  TOKEN_TOO_NEW: 'TOKEN_TOO_NEW',
  TOKEN_AGE_UNKNOWN: 'TOKEN_AGE_UNKNOWN',
  UNTRACKED_ADDRESS: 'UNTRACKED_ADDRESS',
  DATA_INCOMPLETE: 'DATA_INCOMPLETE',
  URL: 'URL',
  MISSING_DISCLAIMER: 'MISSING_DISCLAIMER',
  NUMBER_UNTRACED: 'NUMBER_UNTRACED',
  OFFICIAL_CLAIM: 'OFFICIAL_CLAIM',
} as const
export type ReasonCode = (typeof REASON)[keyof typeof REASON]

export const riskGuardInputSchema = z.object({
  type: z.enum(CONTENT_TYPES),
  text: z.string(),
  /**
   * A discussed token, from indexer tool results. `ageSeconds` null = unknown age.
   * Every 0x address in the text must be in this list.
   */
  tokens: z
    .array(z.object({ address: z.string().regex(/^0x[a-fA-F0-9]{40}$/), ageSeconds: z.number().int().nonnegative().nullable() }))
    .default([]),
  /** false when the tool result is empty or failed. Default false: without evidence of complete data, answer "we do not know". */
  dataComplete: z.boolean().default(false),
  /**
   * Facts from tool results (e.g. "142.10", "35 bps", "0.35%", "7"). When given, every number in the text must be here
   * (pipeline rule 3: every number is traceable to a tool result). Not given = the rule is skipped.
   */
  facts: z.array(z.string()).optional(),
})
export type RiskGuardInput = z.input<typeof riskGuardInputSchema>

export interface RiskGuardConfig {
  /** 'all' = every post enters the approval queue (first 30 days); 'risky' = only the risky ones. */
  approvalMode: 'all' | 'risky'
  /** Minimum age of a token that may be discussed (seconds). Brief: 1 hour. */
  minTokenAgeSeconds: number
}

export const DEFAULT_CONFIG: RiskGuardConfig = { approvalMode: 'all', minTokenAgeSeconds: 3600 }

export interface RiskGuardDecision {
  allowed: boolean
  reasons: ReasonCode[]
  requiresApproval: boolean
}

export interface DecisionLogEntry {
  contentType: ContentType
  contentHash: string
  allowed: boolean
  reasons: ReasonCode[]
  requiresApproval: boolean
}

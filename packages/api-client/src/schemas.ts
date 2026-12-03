import { z } from 'zod'

// API response shapes (CLAUDE.md section 8): raw value plus formatted value, plus a Blockscout link for every commit.
// Money and prices are decimal strings (not floats); times are ISO 8601 UTC.

const hex = z.string().regex(/^0x[0-9a-fA-F]+$/)
const iso = z.string().datetime()

export const predictionSchema = z.object({
  id: z.number().int().nonnegative(),
  status: z.enum(['committed', 'posted', 'revealed']),
  /** Commit hash; text and salt are not opened before reveal. */
  hash: hex,
  commitTxHash: hex,
  commitTxUrl: z.string().url(),
  committedAt: iso,
  maturesAt: iso,
  horizonDays: z.number().int().positive(),
  /** Filled only after reveal. */
  revealed: z
    .object({
      text: z.string(),
      assetSymbol: z.string(),
      direction: z.enum(['up', 'down']),
      won: z.boolean(),
      /** true = stale price (e.g. market closed): recorded but not scored. */
      voided: z.boolean(),
      returnBps: z.number().int(),
      returnFormatted: z.string(),
      revealTxHash: hex,
      revealTxUrl: z.string().url(),
    })
    .nullable(),
})
export type Prediction = z.infer<typeof predictionSchema>

export const proofResponseSchema = z.object({
  stats: z.object({
    scored: z.number().int().nonnegative(),
    wins: z.number().int().nonnegative(),
    /** Committed, not revealed, and still inside the reveal window. */
    pending: z.number().int().nonnegative(),
    /** Every public commit; shown next to the win rate so unrevealed calls cannot hide. */
    committed: z.number().int().nonnegative(),
    /** Committed but never revealed within the 7-day window. */
    expired: z.number().int().nonnegative(),
    /** 0..1; null until at least one prediction is scored. */
    winRate: z.number().min(0).max(1).nullable(),
    avgReturnBps: z.number().int().nullable(),
  }),
  formatted: z.object({
    winRate: z.string().nullable(),
    avgReturn: z.string().nullable(),
  }),
  /** The running Prediction of the Day; `day` is 1..horizonDays. */
  current: z.object({ day: z.number().int().min(1), prediction: predictionSchema }).nullable(),
  recent: z.array(predictionSchema),
  /** Chain serving this data (optional, for a multi-chain web). */
  chainId: z.number().int().positive().optional(),
  explorerBaseUrl: z.string().url().optional(),
})
export type ProofResponse = z.infer<typeof proofResponseSchema>

export const predictionResponseSchema = predictionSchema
export type PredictionResponse = Prediction

export const rugRadarResponseSchema = z.object({
  updatedAt: iso,
  items: z.array(
    z.object({
      token: hex,
      name: z.string().nullable(),
      symbol: z.string().nullable(),
      launchedAt: iso,
      ageSeconds: z.number().int().nonnegative(),
      graduated: z.boolean(),
      creatorTaxBps: z.number().int().nullable(),
      topHolderShareBps: z.number().int().nullable(),
      redFlags: z.array(z.string()),
      /** Elysium launchpad name; null for rows from the Pons indexer. */
      launchpad: z.string().nullable(),
      /** false = no risk analysis exists for this token; never present an empty `redFlags` as "no flags". */
      riskDataAvailable: z.boolean(),
      explorerUrl: z.string().url(),
    }),
  ),
})
export type RugRadarResponse = z.infer<typeof rugRadarResponseSchema>

const decimalAmount = z.object({ raw: z.string().regex(/^\d+$/), decimals: z.number().int(), formatted: z.string() })

/** Stock Token price: Chainlink oracle vs DEX (worker snapshots, 24-hour window). Series from oldest to newest. */
export const marketResponseSchema = z.object({
  updatedAt: iso,
  /** Sorted by the largest 24-hour move; assets without a computed change go last. */
  assets: z.array(
    z.object({
      symbol: z.string(),
      oracle: decimalAmount,
      /** Null when there is no deep enough DEX pool or the gap is implausible. */
      dex: decimalAmount.nullable(),
      /** Positive = DEX above the oracle. */
      gapBps: z.number().int().nullable(),
      gapFormatted: z.string().nullable(),
      /** Null until there is at least 1 hour of history. */
      changeBps: z.number().int().nullable(),
      changeFormatted: z.string().nullable(),
      windowHours: z.number().int().positive().nullable(),
      series: z.array(z.object({ at: iso, oracle: z.string().regex(/^\d+$/), dex: z.string().regex(/^\d+$/).nullable() })),
    }),
  ),
})
export type MarketResponse = z.infer<typeof marketResponseSchema>

export const burnResponseSchema = z.object({
  /** Amount of $ELYS burned: raw (smallest unit), decimals and formatted. */
  totalBurned: z.object({ raw: z.string().regex(/^\d+$/), decimals: z.number().int(), formatted: z.string() }),
  burns: z.array(
    z.object({
      at: iso,
      amount: z.object({ raw: z.string().regex(/^\d+$/), decimals: z.number().int(), formatted: z.string() }),
      txHash: hex,
      txUrl: z.string().url(),
    }),
  ),
})
export type BurnResponse = z.infer<typeof burnResponseSchema>

/** Public pricing overview. Prices are USDG micros (6 decimals) and are edited server-side through env vars. */
export const pricingItemSchema = z.object({
  id: z.enum(['pro', 'ask', 'signals', 'sponsored']),
  name: z.string(),
  /** true when the price is 0. */
  free: z.boolean(),
  price: z.object({ raw: z.string().regex(/^\d+$/), decimals: z.number().int(), formatted: z.string() }),
  /** What one price buys: a subscription period, one analysis or one report. */
  unit: z.enum(['period', 'analysis', 'report']),
  /** Length of one period in days (subscriptions only). */
  periodDays: z.number().int().positive().nullable(),
})
export const pricingResponseSchema = z.object({
  currency: z.enum(['USDG', 'USDC']),
  /** Mirrors PAID_FEATURES_ENABLED: false means buying is not open yet. */
  paymentsOpen: z.boolean(),
  items: z.array(pricingItemSchema),
})
export type PricingItem = z.infer<typeof pricingItemSchema>
export type PricingResponse = z.infer<typeof pricingResponseSchema>

export const signalsResponseSchema = z.object({
  /** Published Elysia public posts, newest first. */
  items: z.array(
    z.object({
      id: z.number().int().nonnegative(),
      kind: z.string(),
      content: z.string(),
      postedAt: iso,
      /** ElysiaLedger id when this post is a committed prediction; otherwise null. */
      ledgerId: z.number().int().nonnegative().nullable(),
    }),
  ),
})
export type SignalsResponse = z.infer<typeof signalsResponseSchema>

export const askRequestSchema = z.object({
  /** Address of the analysed token. */
  address: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  /** USDG payment tx to the Ask Elysia recipient. Omitted when using free holder credit (needs a login session). */
  txHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/).optional(),
})
export type AskRequest = z.infer<typeof askRequestSchema>

export const askResponseSchema = z.object({
  address: z.string(),
  generatedAt: iso,
  /** Risk summary from indexer data only. No data = "we do not know", not a guess. */
  report: z.object({
    /** 'indexer' = a Pons V2 token from our own indexer data; 'external' = another token, limited data from DexScreener and Blockscout. */
    source: z.enum(['indexer', 'external']),
    name: z.string().nullable(),
    symbol: z.string().nullable(),
    ageSeconds: z.number().int().nonnegative(),
    graduated: z.boolean(),
    creatorTaxBps: z.number().int().nullable(),
    topHolderShareBps: z.number().int().nullable(),
    /** Null for 'external' reports: indexer trade counts are not available (see `details.market`). */
    trades: z.object({ total: z.number().int().nonnegative(), buys: z.number().int().nonnegative(), sells: z.number().int().nonnegative() }).nullable(),
    redFlags: z.array(z.string()),
    unknowns: z.array(z.string()),
    /** One-word summary of `signals`: fixed rules, not a prediction and not advice to buy or sell. */
    riskLevel: z.enum(['low', 'medium', 'high', 'unknown']),
    /** Each signal carries its value, rating (ok/watch/risk/unknown) and the threshold used. */
    signals: z.array(
      z.object({
        id: z.string(),
        label: z.string(),
        value: z.string(),
        level: z.enum(['ok', 'watch', 'risk', 'unknown']),
        note: z.string(),
      }),
    ),
    details: z.object({
      /** On-chain address with its Blockscout link. */
      token: z.object({ address: z.string(), url: z.string().url() }),
      /** Null when the creator cannot be read ('external' reports). */
      creator: z.object({ address: z.string(), url: z.string().url() }).nullable(),
      curve: z.object({ address: z.string(), url: z.string().url() }).nullable(),
      /** Pair asset; `symbol` is null when the address is unknown. */
      pair: z.object({ address: z.string(), symbol: z.string().nullable(), decimals: z.number().int().nonnegative().nullable() }).nullable(),
      launchedAt: iso,
      graduatedAt: iso.nullable(),
      /** Market data from DexScreener; null for indexer tokens. Unavailable values are null (not 0). */
      market: z
        .object({
          dex: z.string().nullable(),
          pairUrl: z.string().url().nullable(),
          priceUsd: z.string().nullable(),
          liquidityUsd: z.number().nonnegative().nullable(),
          fdvUsd: z.number().nonnegative().nullable(),
          volume24hUsd: z.number().nonnegative().nullable(),
          buys24h: z.number().int().nonnegative().nullable(),
          sells24h: z.number().int().nonnegative().nullable(),
          priceChange24hPct: z.number().nullable(),
        })
        .nullable(),
      /** Contract verification status on Blockscout; null = unknown. */
      contractVerified: z.boolean().nullable(),
      activity: z.object({
        uniqueTraders: z.number().int().nonnegative(),
        uniqueBuyers: z.number().int().nonnegative(),
        uniqueSellers: z.number().int().nonnegative(),
        tradesLast1h: z.number().int().nonnegative(),
        tradesLast24h: z.number().int().nonnegative(),
        firstTradeAt: iso.nullable(),
        lastTradeAt: iso.nullable(),
        /** Volume in the pair asset: raw value (smallest unit) and formatted. */
        volume: z.object({
          buyRaw: z.string(),
          sellRaw: z.string(),
          netRaw: z.string(),
          buyFormatted: z.string(),
          sellFormatted: z.string(),
          netFormatted: z.string(),
        }),
        largestTrade: z.object({ side: z.enum(['buy', 'sell']), quoteRaw: z.string(), quoteFormatted: z.string(), trader: z.string(), at: iso }).nullable(),
      }).nullable(),
      creatorActivity: z.object({
        trades: z.number().int().nonnegative(),
        buys: z.number().int().nonnegative(),
        sells: z.number().int().nonnegative(),
        soldRaw: z.string(),
        soldFormatted: z.string(),
      }).nullable(),
      /** Null when holder history is incomplete (same as `topHolderShareBps`). */
      holders: z
        .object({
          count: z.number().int().nonnegative(),
          top5ShareBps: z.number().int().nonnegative(),
          top10ShareBps: z.number().int().nonnegative(),
          top: z.array(z.object({ address: z.string(), url: z.string().url(), shareBps: z.number().int().nonnegative() })),
        })
        .nullable(),
    }),
    disclaimer: z.string(),
  }),
  /** Null when the report used free holder credit. */
  paymentTxUrl: z.string().url().nullable(),
})
export type AskResponse = z.infer<typeof askResponseSchema>

export const leaderboardResponseSchema = z.object({
  updatedAt: iso,
  /** Minimum scored calls to be ranked; below it rank = null. */
  minScored: z.number().int().nonnegative(),
  entries: z.array(
    z.object({
      rank: z.number().int().positive().nullable(),
      handle: z.string(),
      displayName: z.string(),
      /** true for Elysia's own row (from /proof). */
      isElysia: z.boolean(),
      scored: z.number().int().nonnegative(),
      wins: z.number().int().nonnegative(),
      pending: z.number().int().nonnegative(),
      winRate: z.number().min(0).max(1).nullable(),
      avgReturnBps: z.number().int().nullable(),
      formatted: z.object({ winRate: z.string().nullable(), avgReturn: z.string().nullable() }),
    }),
  ),
})
export type LeaderboardResponse = z.infer<typeof leaderboardResponseSchema>

// ------------------------------------------------------------- login wallet (SIWE)

export const nonceResponseSchema = z.object({ nonce: z.string().min(8), expiresAt: iso })
export type NonceResponse = z.infer<typeof nonceResponseSchema>

export const verifyRequestSchema = z.object({ message: z.string().min(1).max(4000), signature: z.string().regex(/^0x[0-9a-fA-F]+$/) })
export type VerifyRequest = z.infer<typeof verifyRequestSchema>

export const sessionResponseSchema = z.object({
  /** Bearer token; keep it in sessionStorage and send it in the Authorization header. */
  token: z.string(),
  address: z.string(),
  expiresAt: iso,
})
export type SessionResponse = z.infer<typeof sessionResponseSchema>

export const meResponseSchema = z.object({
  address: z.string(),
  holder: z.object({
    /** false when holder benefits are not configured (no $ELYS token yet or HOLDER_THRESHOLD empty). */
    enabled: z.boolean(),
    isHolder: z.boolean(),
    balance: z.object({ raw: z.string().regex(/^\d+$/), decimals: z.number().int(), formatted: z.string() }).nullable(),
    threshold: z.object({ raw: z.string().regex(/^\d+$/), decimals: z.number().int(), formatted: z.string() }).nullable(),
  }),
  benefits: z.object({
    /** Faster Pro alerts (used by the alert stream when available). */
    earlyAlerts: z.boolean(),
    freeAsksPerMonth: z.number().int().nonnegative(),
    freeAsksRemaining: z.number().int().nonnegative(),
    /** UTC month the credit applies to, `YYYY-MM`. */
    month: z.string(),
  }),
  /** Elysia Pro subscription of this address. */
  pro: z.object({
    active: z.boolean(),
    /** End of the active period; null when never subscribed. Stays filled after expiry. */
    expiresAt: iso.nullable(),
    /** A private Telegram chat is linked to receive alerts. */
    telegramLinked: z.boolean(),
  }),
})
export type MeResponse = z.infer<typeof meResponseSchema>

// ------------------------------------------------------------- Elysia Pro

const unitAmount = z.object({ raw: z.string().regex(/^\d+$/), decimals: z.number().int(), formatted: z.string() })

export const proPlanResponseSchema = z.object({
  /** Price per period in USDG (6 decimals), raw and formatted. */
  price: unitAmount,
  durationDays: z.number().int().positive(),
  /** Send USDG to this address on chain `chainId`, then post the tx hash to POST /pro/subscribe. */
  recipient: z.string(),
  usdgAddress: z.string(),
  chainId: z.number().int().positive(),
  /** Network data for wallet_addEthereumChain when the wallet does not know this chain. */
  chain: z.object({ name: z.string(), rpcUrl: z.string().url(), explorerUrl: z.string().url(), nativeSymbol: z.string().optional() }).optional(),
  /** Symbol of the payment token behind `usdgAddress`. */
  currency: z.enum(['USDG', 'USDC']).optional(),
  /** Telegram bot username (without @) for alerts; null when Telegram is not configured. */
  telegramBot: z.string().nullable(),
})
export type ProPlanResponse = z.infer<typeof proPlanResponseSchema>

/** Ask Elysia: price, recipient and payment chain. Same shape as the Pro plan without the period length and Telegram. */
export const askPlanResponseSchema = proPlanResponseSchema.omit({ durationDays: true, telegramBot: true })
export type AskPlanResponse = z.infer<typeof askPlanResponseSchema>

export const proSubscribeRequestSchema = z.object({ txHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/) })
export type ProSubscribeRequest = z.infer<typeof proSubscribeRequestSchema>

export const proSubscribeResponseSchema = z.object({
  active: z.boolean(),
  expiresAt: iso,
  addedDays: z.number().int().positive(),
  paymentTxUrl: z.string().url(),
})
export type ProSubscribeResponse = z.infer<typeof proSubscribeResponseSchema>

export const telegramLinkResponseSchema = z.object({
  /** Single-use code; send `/start <code>` to the bot (or open `url`). Valid for a short time. */
  code: z.string(),
  url: z.string().url(),
  expiresAt: iso,
})
export type TelegramLinkResponse = z.infer<typeof telegramLinkResponseSchema>

/** One alert in the `GET /alerts/stream` SSE stream (event `alert`, data = this JSON). */
export const alertEventSchema = z.object({
  id: z.number().int().positive(),
  kind: z.string(),
  content: z.string(),
  createdAt: iso,
  /** Scheduled time of the public post on X (15 minutes after the alert). */
  publicAt: iso.nullable(),
})
export type AlertEvent = z.infer<typeof alertEventSchema>

// ------------------------------------------------------------- Signals: transfer whale

export const signalsWhalesResponseSchema = z.object({
  /** Large Stock Token transfers recorded by the indexer, newest first. */
  items: z.array(
    z.object({
      /** `${txHash}-${logIndex}` */
      id: z.string(),
      token: z.string(),
      /** Symbol when the token is known (e.g. NVDA); otherwise null. */
      symbol: z.string().nullable(),
      from: z.string(),
      to: z.string(),
      amount: unitAmount,
      at: iso,
      txHash: hex,
      txUrl: z.string().url(),
    }),
  ),
})
export type SignalsWhalesResponse = z.infer<typeof signalsWhalesResponseSchema>

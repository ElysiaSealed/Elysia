import { z } from 'zod'

// Bentuk response API (CLAUDE.md bagian 8): nilai mentah + nilai terformat, plus link Blockscout untuk setiap commit.
// Uang/harga bertipe string desimal (bukan float); waktu ISO 8601 UTC.

const hex = z.string().regex(/^0x[0-9a-fA-F]+$/)
const iso = z.string().datetime()

export const predictionSchema = z.object({
  id: z.number().int().nonnegative(),
  status: z.enum(['committed', 'posted', 'revealed']),
  /** Hash commit; teks/salt tidak dibuka sebelum reveal. */
  hash: hex,
  commitTxHash: hex,
  commitTxUrl: z.string().url(),
  committedAt: iso,
  maturesAt: iso,
  horizonDays: z.number().int().positive(),
  /** Hanya terisi setelah reveal. */
  revealed: z
    .object({
      text: z.string(),
      assetSymbol: z.string(),
      direction: z.enum(['up', 'down']),
      won: z.boolean(),
      /** true = harga basi (mis. pasar tutup): tercatat tetapi tidak dinilai. */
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
    /** 0..1; null sampai ada prediksi yang dinilai. */
    winRate: z.number().min(0).max(1).nullable(),
    avgReturnBps: z.number().int().nullable(),
  }),
  formatted: z.object({
    winRate: z.string().nullable(),
    avgReturn: z.string().nullable(),
  }),
  /** Prediction of the Day yang sedang berjalan; `day` 1..horizonDays. */
  current: z.object({ day: z.number().int().min(1), prediction: predictionSchema }).nullable(),
  recent: z.array(predictionSchema),
  /** Chain yang melayani data ini (opsional, untuk web multi-chain). */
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

/** Harga Stock Token: oracle Chainlink vs DEX (snapshot worker, jendela 24 jam). Seri dari yang lama ke baru. */
export const marketResponseSchema = z.object({
  updatedAt: iso,
  /** Diurutkan dari pergerakan 24 jam terbesar; aset tanpa perubahan terhitung di belakang. */
  assets: z.array(
    z.object({
      symbol: z.string(),
      oracle: decimalAmount,
      /** Null bila tidak ada pool DEX yang cukup dalam atau selisihnya tidak wajar. */
      dex: decimalAmount.nullable(),
      /** Positif = DEX di atas oracle. */
      gapBps: z.number().int().nullable(),
      gapFormatted: z.string().nullable(),
      /** Null sampai ada riwayat minimal 1 jam. */
      changeBps: z.number().int().nullable(),
      changeFormatted: z.string().nullable(),
      windowHours: z.number().int().positive().nullable(),
      series: z.array(z.object({ at: iso, oracle: z.string().regex(/^\d+$/), dex: z.string().regex(/^\d+$/).nullable() })),
    }),
  ),
})
export type MarketResponse = z.infer<typeof marketResponseSchema>

export const burnResponseSchema = z.object({
  /** Jumlah $ELYS dibakar: mentah (unit terkecil) + desimal + terformat. */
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
  /** Post publik Elysia yang sudah terbit, terbaru dulu. */
  items: z.array(
    z.object({
      id: z.number().int().nonnegative(),
      kind: z.string(),
      content: z.string(),
      postedAt: iso,
      /** Id ElysiaLedger bila post ini adalah prediksi yang ter-commit; selain itu null. */
      ledgerId: z.number().int().nonnegative().nullable(),
    }),
  ),
})
export type SignalsResponse = z.infer<typeof signalsResponseSchema>

export const askRequestSchema = z.object({
  /** Alamat token yang dianalisis. */
  address: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  /** Tx pembayaran USDG ke penerima Ask Elysia. Dihilangkan bila memakai kredit gratis holder (butuh sesi login). */
  txHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/).optional(),
})
export type AskRequest = z.infer<typeof askRequestSchema>

export const askResponseSchema = z.object({
  address: z.string(),
  generatedAt: iso,
  /** Ringkasan risiko berbasis data indexer saja. Tanpa data = "tidak tahu", bukan tebakan. */
  report: z.object({
    /** 'indexer' = token Pons V2 dari data indexer sendiri; 'external' = token lain, data terbatas dari DexScreener dan Blockscout. */
    source: z.enum(['indexer', 'external']),
    name: z.string().nullable(),
    symbol: z.string().nullable(),
    ageSeconds: z.number().int().nonnegative(),
    graduated: z.boolean(),
    creatorTaxBps: z.number().int().nullable(),
    topHolderShareBps: z.number().int().nullable(),
    /** Null untuk laporan 'external': jumlah trade dari indexer tidak tersedia (lihat `details.market`). */
    trades: z.object({ total: z.number().int().nonnegative(), buys: z.number().int().nonnegative(), sells: z.number().int().nonnegative() }).nullable(),
    redFlags: z.array(z.string()),
    unknowns: z.array(z.string()),
    /** Ringkasan satu kata dari `signals`: aturan tetap, bukan prediksi dan bukan saran beli atau jual. */
    riskLevel: z.enum(['low', 'medium', 'high', 'unknown']),
    /** Setiap sinyal membawa nilai, penilaian (ok/watch/risk/unknown), dan ambang yang dipakai. */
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
      /** Alamat on-chain beserta link Blockscout. */
      token: z.object({ address: z.string(), url: z.string().url() }),
      /** Null bila kreator tidak dapat dibaca (laporan 'external'). */
      creator: z.object({ address: z.string(), url: z.string().url() }).nullable(),
      curve: z.object({ address: z.string(), url: z.string().url() }).nullable(),
      /** Aset pasangan; `symbol` null bila alamatnya tidak dikenal. */
      pair: z.object({ address: z.string(), symbol: z.string().nullable(), decimals: z.number().int().nonnegative().nullable() }).nullable(),
      launchedAt: iso,
      graduatedAt: iso.nullable(),
      /** Data pasar dari DexScreener; null untuk token indexer. Nilai yang tidak tersedia = null (bukan 0). */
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
      /** Status verifikasi kontrak di Blockscout; null = tidak diketahui. */
      contractVerified: z.boolean().nullable(),
      activity: z.object({
        uniqueTraders: z.number().int().nonnegative(),
        uniqueBuyers: z.number().int().nonnegative(),
        uniqueSellers: z.number().int().nonnegative(),
        tradesLast1h: z.number().int().nonnegative(),
        tradesLast24h: z.number().int().nonnegative(),
        firstTradeAt: iso.nullable(),
        lastTradeAt: iso.nullable(),
        /** Volume dalam aset pasangan: nilai mentah (unit terkecil) dan terformat. */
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
      /** Null bila riwayat holder tidak lengkap (sama seperti `topHolderShareBps`). */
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
  /** Null bila laporan memakai kredit gratis holder. */
  paymentTxUrl: z.string().url().nullable(),
})
export type AskResponse = z.infer<typeof askResponseSchema>

export const leaderboardResponseSchema = z.object({
  updatedAt: iso,
  /** Jumlah call ternilai minimum agar masuk peringkat; di bawahnya rank = null. */
  minScored: z.number().int().nonnegative(),
  entries: z.array(
    z.object({
      rank: z.number().int().positive().nullable(),
      handle: z.string(),
      displayName: z.string(),
      /** true untuk baris Elysia sendiri (dari /proof). */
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
  /** Token bearer; simpan di sessionStorage, kirim lewat header Authorization. */
  token: z.string(),
  address: z.string(),
  expiresAt: iso,
})
export type SessionResponse = z.infer<typeof sessionResponseSchema>

export const meResponseSchema = z.object({
  address: z.string(),
  holder: z.object({
    /** false bila benefit holder belum dikonfigurasi (token $ELYS belum ada atau HOLDER_THRESHOLD kosong). */
    enabled: z.boolean(),
    isHolder: z.boolean(),
    balance: z.object({ raw: z.string().regex(/^\d+$/), decimals: z.number().int(), formatted: z.string() }).nullable(),
    threshold: z.object({ raw: z.string().regex(/^\d+$/), decimals: z.number().int(), formatted: z.string() }).nullable(),
  }),
  benefits: z.object({
    /** Alert Pro lebih cepat (dipakai alert stream saat tersedia). */
    earlyAlerts: z.boolean(),
    freeAsksPerMonth: z.number().int().nonnegative(),
    freeAsksRemaining: z.number().int().nonnegative(),
    /** Bulan UTC kredit berlaku, `YYYY-MM`. */
    month: z.string(),
  }),
  /** Langganan Elysia Pro milik alamat ini. */
  pro: z.object({
    active: z.boolean(),
    /** Akhir masa aktif; null bila belum pernah berlangganan. Tetap terisi setelah kedaluwarsa. */
    expiresAt: iso.nullable(),
    /** Chat Telegram pribadi sudah ditautkan untuk menerima alert. */
    telegramLinked: z.boolean(),
  }),
})
export type MeResponse = z.infer<typeof meResponseSchema>

// ------------------------------------------------------------- Elysia Pro

const unitAmount = z.object({ raw: z.string().regex(/^\d+$/), decimals: z.number().int(), formatted: z.string() })

export const proPlanResponseSchema = z.object({
  /** Harga per periode dalam USDG (6 desimal), nilai mentah dan terformat. */
  price: unitAmount,
  durationDays: z.number().int().positive(),
  /** Kirim USDG ke alamat ini di chain `chainId`, lalu kirim tx hash ke POST /pro/subscribe. */
  recipient: z.string(),
  usdgAddress: z.string(),
  chainId: z.number().int().positive(),
  /** Data jaringan untuk wallet_addEthereumChain bila wallet belum mengenal chain ini. */
  chain: z.object({ name: z.string(), rpcUrl: z.string().url(), explorerUrl: z.string().url(), nativeSymbol: z.string().optional() }).optional(),
  /** Symbol of the payment token behind `usdgAddress`. */
  currency: z.enum(['USDG', 'USDC']).optional(),
  /** Username bot Telegram (tanpa @) untuk alert; null bila Telegram belum dikonfigurasi. */
  telegramBot: z.string().nullable(),
})
export type ProPlanResponse = z.infer<typeof proPlanResponseSchema>

/** Ask Elysia: harga, penerima, dan chain pembayaran. Bentuk sama dengan rencana Pro tanpa lama periode dan Telegram. */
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
  /** Kode sekali pakai; kirim `/start <kode>` ke bot (atau buka `url`). Berlaku singkat. */
  code: z.string(),
  url: z.string().url(),
  expiresAt: iso,
})
export type TelegramLinkResponse = z.infer<typeof telegramLinkResponseSchema>

/** Satu alert di stream SSE `GET /alerts/stream` (event `alert`, data = JSON ini). */
export const alertEventSchema = z.object({
  id: z.number().int().positive(),
  kind: z.string(),
  content: z.string(),
  createdAt: iso,
  /** Jadwal post publik di X (15 menit setelah alert). */
  publicAt: iso.nullable(),
})
export type AlertEvent = z.infer<typeof alertEventSchema>

// ------------------------------------------------------------- Signals: transfer whale

export const signalsWhalesResponseSchema = z.object({
  /** Transfer Stock Token besar yang tercatat indexer, terbaru dulu. */
  items: z.array(
    z.object({
      /** `${txHash}-${logIndex}` */
      id: z.string(),
      token: z.string(),
      /** Simbol bila token dikenal (mis. NVDA); selain itu null. */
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

import { z } from 'zod'
import { createDb } from '@elysia/db'
import { createPublicClient, http } from 'viem'
import { CHAINS, chainSlug } from '@elysia/shared'
import { buildApp } from './app'
import { createChainReader } from './chain-data'
import { resolvePaymentNetwork } from './payment-network'

const env = z
  .object({
    DATABASE_URL: z.string().min(1),
    PORT: z.coerce.number().int().default(4000),
    /** Web origin for CORS; several are comma separated. */
    WEB_ORIGIN: z.string().optional(),
    LEADERBOARD_MIN_SCORED: z.coerce.number().int().min(1).default(3),
    /** Free Ask rate limit per IP. PENDING: temporary numbers, to be evaluated. */
    ASK_RATE_PER_MINUTE: z.coerce.number().int().min(1).default(10),
    ASK_RATE_PER_DAY: z.coerce.number().int().min(1).default(100),
    /** Cap on all free Ask requests per UTC day, from every IP together (Supabase egress budget). */
    ASK_GLOBAL_PER_DAY: z.coerce.number().int().min(1).default(2000),
    /** Trusted reverse-proxy hops (Railway etc.). 0 = ignore X-Forwarded-For (safe default; behind a proxy every client shares one IP until set). */
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(0),
    PAID_FEATURES_ENABLED: z.enum(['true', 'false']).default('false'),
    /** Ask Elysia: USDG payment recipient (default TREASURY_ADDRESS) and minimum price (smallest unit, 1000000 = $1). */
    ASK_PAYMENT_RECIPIENT: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional(),
    TREASURY_ADDRESS: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional(),
    ASK_PRICE_USDG_MICROS: z.coerce.bigint().nonnegative().default(0n),
    /** Legacy payment RPC. No default (was Robinhood); payment stays off unless PAYMENT_CHAIN_ID is set explicitly. */
    ASK_RPC_URL: z.string().url().optional(),
    /** Payment network. 46630 is only for tests with PAYMENT_USDG_ADDRESS = a test token. */
    PAYMENT_CHAIN_ID: z.coerce.number().int().optional(),
    PAYMENT_USDG_ADDRESS: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional().or(z.literal('')),
    PAYMENT_RPC_URL: z.string().url().optional().or(z.literal('')),
    /** Elysia Pro: recipient (default = the Ask Elysia recipient), price per period (smallest unit, 5000000 = $5), period length (days). */
    PRO_PAYMENT_RECIPIENT: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional(),
    PRO_PRICE_USDG_MICROS: z.coerce.bigint().positive().default(5_000_000n),
    PRO_DAYS: z.coerce.number().int().min(1).default(30),
    /** Signals API and Sponsored report prices (USDG micros, 1000000 = $1). Sold by contact; shown by GET /pricing. Temporary values, edit freely. */
    /** Seconds public read endpoints are cached in memory (Supabase free plan egress). 0 disables the cache. */
    PUBLIC_CACHE_SECONDS: z.coerce.number().int().min(0).default(120),
    SIGNALS_PRICE_USDG_MICROS: z.coerce.bigint().nonnegative().default(499_000_000n),
    SIGNALS_PERIOD_DAYS: z.coerce.number().int().min(1).default(30),
    SPONSORED_PRICE_USDG_MICROS: z.coerce.bigint().nonnegative().default(750_000_000n),
    /** Telegram bot username (without @) for the Pro alert link; empty = Telegram link disabled. */
    TELEGRAM_BOT_USERNAME: z.string().regex(/^[A-Za-z0-9_]{5,32}$/).optional().or(z.literal('')),
    /** $ELYS holder benefits: token (exists after launch) and balance threshold (smallest unit, 18 decimals). Empty = disabled. */
    ELYS_TOKEN_ADDRESS: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional().or(z.literal('')),
    HOLDER_THRESHOLD: z.coerce.bigint().positive().optional().or(z.literal('')),
    HOLDER_FREE_ASKS_PER_MONTH: z.coerce.number().int().min(0).default(3),
    /** Legacy holder benefit RPC. No default (was Robinhood); the holder benefit needs it set explicitly. */
    HOLDER_RPC_URL: z.string().url().optional(),
    SESSION_TTL_HOURS: z.coerce.number().int().min(1).default(24),
    EXPLORER_URL: z.string().url().default(CHAINS.elysium.explorer),
    /** Explorer transaction path; '/transaction/' on Elysium. */
    EXPLORER_TX_PATH: z.string().default(CHAINS.elysium.explorerTxPath),
    /** Chain ID this service serves (for ?chain= validation). Default: Elysium mainnet. */
    CHAIN_ID: z.coerce.number().int().default(CHAINS.elysium.id),
    /** Explorer for Pons token links: indexed tokens are on mainnet, so the default is mainnet (not EXPLORER_URL). */
    TOKEN_EXPLORER_URL: z.string().url().optional(),
    /** JSON: {"0xalamat": "NVDA"} */
    ASSET_SYMBOLS: z.string().default('{}'),
  })
  .parse(process.env)

const symbols = z.record(z.string()).parse(JSON.parse(env.ASSET_SYMBOLS))
const { db } = createDb(env.DATABASE_URL)
const askRecipient = env.ASK_PAYMENT_RECIPIENT ?? env.TREASURY_ADDRESS
// Official USDG exists on mainnet only; testnet uses a test token from env. Without a recipient or USDG, /ask answers 503.
// Payment is off by default: no PAYMENT_CHAIN_ID means no network, so Ask/Pro payment endpoints answer 503.
const network =
  env.PAYMENT_CHAIN_ID === undefined
    ? undefined
    : resolvePaymentNetwork({
        PAYMENT_CHAIN_ID: env.PAYMENT_CHAIN_ID,
        PAYMENT_USDG_ADDRESS: env.PAYMENT_USDG_ADDRESS || undefined,
        PAYMENT_RPC_URL: env.PAYMENT_RPC_URL || undefined,
        ASK_RPC_URL: env.ASK_RPC_URL,
      })
const ask =
  askRecipient && network
    ? {
        client: createPublicClient({ transport: http(network.rpcUrl) }),
        usdg: network.usdg,
        recipient: askRecipient as `0x${string}`,
        minAmount: env.ASK_PRICE_USDG_MICROS,
        chainId: network.chainId,
        currency: network.currency,
        chain: network.chain,
      }
    : undefined
const proRecipient = env.PRO_PAYMENT_RECIPIENT ?? askRecipient
const pro =
  proRecipient && network
    ? {
        payment: {
          client: createPublicClient({ transport: http(network.rpcUrl) }),
          usdg: network.usdg,
          recipient: proRecipient as `0x${string}`,
          minAmount: env.PRO_PRICE_USDG_MICROS,
        },
        days: env.PRO_DAYS,
        chainId: network.chainId,
        currency: network.currency,
        chain: network.chain,
        ...(env.TELEGRAM_BOT_USERNAME ? { telegramBot: env.TELEGRAM_BOT_USERNAME } : {}),
      }
    : undefined
// SIWE domain = host of the web origins allowed by CORS (WEB_ORIGIN, several are comma separated).
const siweDomains = (env.WEB_ORIGIN ?? '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean)
  .map((o) => new URL(o).host)
const holder =
  env.ELYS_TOKEN_ADDRESS && env.HOLDER_THRESHOLD && env.HOLDER_RPC_URL
    ? {
        client: createPublicClient({ transport: http(env.HOLDER_RPC_URL) }),
        token: env.ELYS_TOKEN_ADDRESS as `0x${string}`,
        threshold: BigInt(env.HOLDER_THRESHOLD),
        decimals: 18,
        freeAsksPerMonth: env.HOLDER_FREE_ASKS_PER_MONTH,
      }
    : undefined
// The Elysium explorer blocks automated requests, so holders and creator are computed from the chain. No retries: a refused
// log range is split by the reader instead.
const chainReader =
  env.CHAIN_ID === CHAINS.elysium.id ? createChainReader(createPublicClient({ transport: http(CHAINS.elysium.rpc, { timeout: 15_000, retryCount: 0 }) })) : undefined
const app = buildApp({
  ...(chainReader ? { chainReader } : {}),
  db,
  explorerUrl: env.EXPLORER_URL.replace(/\/$/, ''),
  explorerTxPath: env.EXPLORER_TX_PATH.startsWith('/') ? env.EXPLORER_TX_PATH : `/${env.EXPLORER_TX_PATH}`,
  chainId: env.CHAIN_ID,
  chainSlugValue: chainSlug(env.CHAIN_ID),
  // Without TOKEN_EXPLORER_URL, token links fall back to EXPLORER_URL (Elysium mainnet by default).
  ...(env.TOKEN_EXPLORER_URL ? { tokenExplorerUrl: env.TOKEN_EXPLORER_URL.replace(/\/$/, '') } : {}),
  webOrigin: env.WEB_ORIGIN,
  leaderboardMinScored: env.LEADERBOARD_MIN_SCORED,
  paidFeaturesEnabled: env.PAID_FEATURES_ENABLED === 'true',
  publicCacheSeconds: env.PUBLIC_CACHE_SECONDS,
  pricing: {
    currency: network?.currency ?? (env.CHAIN_ID === CHAINS.elysium.id ? 'USDC' : 'USDG'),
    pro: { priceMicros: env.PRO_PRICE_USDG_MICROS, days: env.PRO_DAYS },
    ask: { priceMicros: env.ASK_PRICE_USDG_MICROS },
    signals: { priceMicros: env.SIGNALS_PRICE_USDG_MICROS, days: env.SIGNALS_PERIOD_DAYS },
    sponsored: { priceMicros: env.SPONSORED_PRICE_USDG_MICROS },
  },
  askRateLimit: { perMinute: env.ASK_RATE_PER_MINUTE, perDay: env.ASK_RATE_PER_DAY, globalPerDay: env.ASK_GLOBAL_PER_DAY },
  trustProxyHops: env.TRUST_PROXY_HOPS,
  ask,
  pro,
  auth: siweDomains.length ? { domains: siweDomains, sessionTtlSeconds: env.SESSION_TTL_HOURS * 3600, nonceTtlSeconds: 300, holder } : undefined,
  symbols: Object.fromEntries(Object.entries(symbols).map(([k, v]) => [k.toLowerCase(), v])),
})

await app.listen({ port: env.PORT, host: '0.0.0.0' })
console.log(`Elysia API on :${env.PORT}`)

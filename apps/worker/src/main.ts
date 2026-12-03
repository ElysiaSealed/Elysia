import { createPublicClient, createWalletClient, defineChain, http } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { z } from 'zod'
import { CHAINS } from '@elysia/shared'
import testnetAddresses from '../../../packages/contracts-abi/addresses/testnet.json'
import { createDb } from '@elysia/db'
import { configurePostGap, configureRiskGuard, releaseDueAlerts } from './queue'
import { createXClient } from './x'
import { publishDue, revealMatured, type CycleDeps, type PublishDeps } from './cycle'
import { newDailyState, runDailyPrediction, type DailyDeps } from './daily'
import { DEFAULT_KEEPER_CONFIG, mirrorPrices, type KeeperDeps, type MirrorFeed } from './keeper'
import { optionalEncKey, optionalPrivateKey } from './keys'
import { createHyperliquidCandles } from './candles'
import { createLedgerClient } from './ledger'
import { dispatchProAlerts, pollTelegram } from './pro'
import { TelegramApi, TelegramBot } from './telegram'
import { DEFAULT_LLM_MODELS, OpenAiCompatibleLlm, pricingFromEnv } from './llm'
import { checkDatabaseSize, DEFAULT_RETENTION, pruneOldData } from './retention'
import { MAINNET_ORACLE_ASSETS, createFeedHistory, createFeedReader } from './oracle'
import { createDexClient, makeDexSource } from './dex'
import { recordMarketSnapshots, type MarketDeps } from './market'
import { runDailyReports, type ReportDeps } from './reports'
import { DEFAULT_PULSE_WINDOWS, newPulseState, runPulse, type PulseDeps } from './pulse'
import { resolveRpcUrl } from './rpc'

const env = z
  .object({
    DATABASE_URL: z.string().min(1),
    /** Optional: Elysium (99901) and Robinhood Chain mainnet (4663) default to their configured RPC; any other chain needs it explicitly. An empty value is invalid. */
    RPC_URL: z.string().url().optional(),
    CHAIN_ID: z.coerce.number().int().default(CHAINS.elysium.id),
    PREIMAGE_KEY: optionalEncKey,
    ELYSIA_LEDGER_ADDRESS: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional(),
    AGENT_PRIVATE_KEY: optionalPrivateKey,
    X_POST_MODE: z.enum(['dry', 'live']).default('dry'),
    /** false (default) = live posts go to the public Telegram channel only and X is never called. true = also post to X (needs X credentials). */
    X_POST_ENABLED: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
    /** X credentials (OAuth 1.0a, the ELYSIA X account). Set by the owner in the host dashboard and never logged. All are required when X_POST_MODE=live. */
    X_API_KEY: z.string().optional(),
    X_API_SECRET: z.string().optional(),
    X_ACCESS_TOKEN: z.string().optional(),
    X_ACCESS_SECRET: z.string().optional(),
    /** Lifetime limit of live posts in this database. 0 = no live posts; 'unlimited' = no limit (turned on at launch). */
    X_LIVE_POST_CAP: z.union([z.literal('unlimited'), z.coerce.number().int().min(0)]).default(0),
    /** Minimum gap between live posts (minutes). Head Dev direction: 30. */
    POST_INTERVAL_MINUTES: z.coerce.number().int().min(1).default(30),
    /** Approved live posts older than this (hours since creation) are rejected instead of sent. */
    POST_MAX_AGE_HOURS: z.coerce.number().int().min(1).default(12),
    /** Post kinds allowed to reach X, comma separated (e.g. daily_summary,pons_report). Empty = all kinds. */
    X_POST_KINDS: z.string().optional(),
    /** all = every post waits for human approval (first 30 days, brief); risky = only risky ones (sponsored, replies, risk reports, blocked ones). */
    APPROVAL_MODE: z.enum(['all', 'risky']).default('all'),
    LOOP_SECONDS: z.coerce.number().int().min(10).default(60),
    /** Supabase free plan housekeeping: retention of derived data (days) and database size thresholds (MB). */
    RETAIN_TRADES_DAYS: z.coerce.number().int().min(1).default(DEFAULT_RETENTION.tradesDays),
    RETAIN_WHALES_DAYS: z.coerce.number().int().min(1).default(DEFAULT_RETENTION.whalesDays),
    RETAIN_SNAPSHOTS_DAYS: z.coerce.number().int().min(2).default(DEFAULT_RETENTION.snapshotsDays),
    RETAIN_ALERTS_DAYS: z.coerce.number().int().min(1).default(DEFAULT_RETENTION.alertsDays),
    RETAIN_LAUNCHES_DAYS: z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().int().min(1).optional()),
    DB_SIZE_WARN_MB: z.coerce.number().int().positive().default(350),
    DB_SIZE_LIMIT_MB: z.coerce.number().int().positive().default(420),
    /** Pulse: one post from a real event (Pons graduation or launch, Stock Token price) at most every PULSE_INTERVAL_MINUTES. Off by default; the "pulse" queue kind must be in X_POST_KINDS to reach X. */
    PULSE_ENABLED: z.enum(['true', 'false']).default('false'),
    PULSE_INTERVAL_MINUTES: z.coerce.number().int().min(1).default(30),
    /** Prediction of the Day: only runs when LLM_API_KEY is set (a mock LLM must never commit anything on-chain). */
    /** Public backup channel; without both there is no Telegram from the worker. */
    TELEGRAM_BOT_TOKEN: z.string().optional(),
    TELEGRAM_CHAT_ID: z.string().optional(),
    LLM_API_KEY: z.string().optional(),
    LLM_BASE_URL: z.string().url().optional(),
    LLM_MODEL_SMALL: z.string().default(DEFAULT_LLM_MODELS.small),
    LLM_MODEL_LARGE: z.string().default(DEFAULT_LLM_MODELS.large),
    DAILY_PREDICTION_HOUR_UTC: z.coerce.number().int().min(0).max(23).default(9),
    /** Daily Stock Token summary and Pons report: earliest UTC hour they are created (approval queue, no on-chain commit). */
    DAILY_SUMMARY_HOUR_UTC: z.coerce.number().int().min(0).max(23).default(13),
    PONS_REPORT_HOUR_UTC: z.coerce.number().int().min(0).max(23).default(15),
    /** JSON [{"symbol":"NVDA","asset":"0x..","feed":"0x.."}] Chainlink Stock Token feeds (oracle RPC); empty = mainnet Stock Token (NVDA). */
    SUMMARY_ASSETS: z.string().optional(),
    MARKET_INTERVAL_SECONDS: z.coerce.number().int().min(60).default(600),
    /** DEX vs oracle gap: the deepest Uniswap v4 NVDA/USDG pool is picked automatically; DEX_POOL_ID pins one pool (0x + 64 hex). Minimum depth in USDG. */
    DEX_POOL_ID: z.string().regex(/^0x[0-9a-fA-F]{64}$/).optional().or(z.literal('')),
    DEX_MIN_DEPTH_USDG: z.coerce.number().positive().default(1000),
    /** TESTNET price keeper: its own wallet (not the agent) pushes rounds to mock feeds. Empty = disabled. */
    KEEPER_PRIVATE_KEY: optionalPrivateKey,
    /** JSON [{"symbol":"NVDA","source":"0x..mainnet","target":"0x..mock"}]; empty = the mock feeds in addresses/testnet.json (CHAIN_ID=46630). */
    KEEPER_FEEDS: z.string().optional(),
    /** RPC where legacy Chainlink and Uniswap feeds are read (Robinhood). No default: Stock Token reports, market snapshots and the Chainlink mirror stay off until set explicitly. */
    ORACLE_RPC_URL: z.string().url().optional(),
    KEEPER_INTERVAL_SECONDS: z.coerce.number().int().min(60).default(300),
  })
  .parse(process.env)

// Fails at startup on a missing RPC (non-mainnet chain) or a chain id / RPC mismatch.
const rpcUrl = resolveRpcUrl(env.CHAIN_ID, env.RPC_URL)

configureRiskGuard({ approvalMode: env.APPROVAL_MODE })
configurePostGap(env.POST_INTERVAL_MINUTES * 60_000)

// Live mode is only turned on by the project owner (env in the dashboard) and needs complete X credentials.
const xCreds = env.X_API_KEY && env.X_API_SECRET && env.X_ACCESS_TOKEN && env.X_ACCESS_SECRET
  ? { apiKey: env.X_API_KEY, apiSecret: env.X_API_SECRET, accessToken: env.X_ACCESS_TOKEN, accessSecret: env.X_ACCESS_SECRET }
  : null
if (env.X_POST_MODE === 'live' && env.X_POST_ENABLED && !xCreds) throw new Error('X_POST_MODE=live needs X_API_KEY, X_API_SECRET, X_ACCESS_TOKEN, X_ACCESS_SECRET')
const publish = env.X_POST_MODE === 'live'
  ? {
      ...(env.X_POST_ENABLED && xCreds ? { x: createXClient(xCreds) } : {}),
      liveCap: env.X_LIVE_POST_CAP === 'unlimited' ? Number.POSITIVE_INFINITY : env.X_LIVE_POST_CAP,
      minGapMs: env.POST_INTERVAL_MINUTES * 60_000,
      maxAgeMs: env.POST_MAX_AGE_HOURS * 3_600_000,
      ...(env.X_POST_KINDS ? { kinds: env.X_POST_KINDS.split(',').map((k) => k.trim()).filter(Boolean) } : {}),
    }
  : undefined

const { db } = createDb(env.DATABASE_URL)

// The public backup channel (Telegram) and the X publisher do not need the ledger: data posts (pulse, reports) publish even when commit/reveal is off.
const backup = env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID ? new TelegramBot(env.TELEGRAM_BOT_TOKEN, env.TELEGRAM_CHAT_ID) : undefined
const publishDeps: PublishDeps = { db, ...(publish ? { publish } : {}), ...(backup ? { backup } : {}) }

// Commit/reveal is active only when the agent key, ledger address and encryption key are all present.
const ledgerReady = Boolean(env.AGENT_PRIVATE_KEY && env.ELYSIA_LEDGER_ADDRESS && env.PREIMAGE_KEY)
const deps: CycleDeps | null = ledgerReady
  ? {
      db,
      encKey: env.PREIMAGE_KEY!,
      mode: env.X_POST_MODE,
      candles: createHyperliquidCandles(),
      ...(publish ? { publish } : {}),
      ...(backup ? { backup } : {}),
      ledger: createLedgerClient({
        rpcUrl,
        chainId: env.CHAIN_ID,
        ledgerAddress: env.ELYSIA_LEDGER_ADDRESS as `0x${string}`,
        agentPrivateKey: env.AGENT_PRIVATE_KEY as `0x${string}`,
      }),
    }
  : null

// The Stock Token features (daily summary, Pons report, pulse, market snapshots) read Robinhood data only. They stay off
// on any other chain, so an old ORACLE_RPC_URL cannot publish Robinhood reports from an Elysium deployment.
const robinhoodData = env.CHAIN_ID === CHAINS.mainnet.id || env.CHAIN_ID === CHAINS.testnet.id
const oracleRpcUrl = robinhoodData ? env.ORACLE_RPC_URL : undefined

// One LLM client for all jobs (prediction and reports). Without LLM_API_KEY none is created (a mock must not post).
const llm =
  env.LLM_API_KEY && env.LLM_BASE_URL
    ? new OpenAiCompatibleLlm({
        baseUrl: env.LLM_BASE_URL,
        apiKey: env.LLM_API_KEY,
        modelSmall: env.LLM_MODEL_SMALL,
        modelLarge: env.LLM_MODEL_LARGE,
        pricing: pricingFromEnv(process.env),
      })
    : null

const daily: DailyDeps | null =
  deps && llm
    ? {
        cycle: deps,
        llm,
        cfg: { hourUtc: env.DAILY_PREDICTION_HOUR_UTC, maxAttemptsPerDay: 3, minRetryMs: 15 * 60 * 1000 },
        state: newDailyState(),
      }
    : null

// Daily Stock Token summary and Pons V2 report: indexer/oracle data -> LLM -> RiskGuard -> approval queue. No on-chain commit,
// so only the LLM is needed (not the agent key). Post mode stays dry; public posts need the owner's permission.
const summaryAssetsSchema = z.array(z.object({ symbol: z.string().min(1), asset: z.string().regex(/^0x[0-9a-fA-F]{40}$/), feed: z.string().regex(/^0x[0-9a-fA-F]{40}$/) }))
const stockAssets = (
  env.SUMMARY_ASSETS ? summaryAssetsSchema.parse(JSON.parse(env.SUMMARY_ASSETS)) : MAINNET_ORACLE_ASSETS.filter((a) => a.symbol !== 'ETH')
) as { symbol: string; asset: `0x${string}`; feed: `0x${string}` }[]
// The DEX price source (Uniswap v4 mainnet) is shared by the daily reports and market snapshots.
const dexSource =
  oracleRpcUrl && CHAINS.mainnet.uniswapV4.poolManager && CHAINS.mainnet.usdg
    ? makeDexSource(createDexClient(oracleRpcUrl, CHAINS.mainnet.uniswapV4.poolManager), {
        usdg: CHAINS.mainnet.usdg,
        usdgDecimals: 6,
        minDepthUsdg: env.DEX_MIN_DEPTH_USDG,
        ...(env.DEX_POOL_ID ? { poolIdOverride: env.DEX_POOL_ID as `0x${string}` } : {}),
      })
    : undefined
const reports: ReportDeps | null = llm && oracleRpcUrl
  ? {
      db,
      llm,
      mode: env.X_POST_MODE,
      history: createFeedHistory(oracleRpcUrl),
      ...(dexSource ? { dex: dexSource } : {}),
      cfg: { summaryHourUtc: env.DAILY_SUMMARY_HOUR_UTC, ponsHourUtc: env.PONS_REPORT_HOUR_UTC, stockAssets, maxAttemptsPerDay: 3, minRetryMs: 15 * 60 * 1000 },
      state: new Map(),
    }
  : null
console.log(
  reports
    ? `worker: daily reports ON (Stock Token summary ${env.DAILY_SUMMARY_HOUR_UTC}:00 UTC, Pons report ${env.PONS_REPORT_HOUR_UTC}:00 UTC)`
    : 'worker: daily reports OFF (needs a Robinhood CHAIN_ID, LLM_API_KEY, LLM_BASE_URL and ORACLE_RPC_URL)',
)

const pulse: PulseDeps | null =
  reports && env.PULSE_ENABLED === 'true'
    ? {
        report: reports,
        cfg: {
          intervalMs: env.PULSE_INTERVAL_MINUTES * 60_000,
          ...DEFAULT_PULSE_WINDOWS,
          minRetryMs: 5 * 60_000,
          maxFailuresPerTopic: 3,
          liveCap: env.X_LIVE_POST_CAP === 'unlimited' ? Number.POSITIVE_INFINITY : env.X_LIVE_POST_CAP,
        },
        state: newPulseState(),
      }
    : null
console.log(pulse ? `worker: pulse ON (one post every ${env.PULSE_INTERVAL_MINUTES} minutes when there is a new topic)` : 'worker: pulse OFF')

// Oracle and DEX price snapshots for the "Stock Token movers" card on the web (no LLM). Mainnet read-only; no keys.
const market: MarketDeps | null = oracleRpcUrl
  ? {
      db,
      history: createFeedHistory(oracleRpcUrl),
      ...(dexSource ? { dex: dexSource } : {}),
      assets: stockAssets,
      retentionMs: 8 * 24 * 3600_000,
    }
  : null
console.log(market ? `worker: price snapshots ON (${stockAssets.map((a) => a.symbol).join(', ')} every ${env.MARKET_INTERVAL_SECONDS} s)` : 'worker: price snapshots OFF (needs ORACLE_RPC_URL)')
let lastMarketAt = 0

// Testnet price keeper: copies mainnet Chainlink prices to mock feeds so prediction reveals can run.
const mirrorSchema = z.array(z.object({ symbol: z.string(), source: z.string().regex(/^0x[0-9a-fA-F]{40}$/), target: z.string().regex(/^0x[0-9a-fA-F]{40}$/) }))

/** Default mirrors for Robinhood testnet (46630): NVDA and ETH from mainnet Chainlink. */
const defaultRobinhoodTestnetMirrors = (): MirrorFeed[] => {
  const c = testnetAddresses.contracts as Record<string, string | undefined>
  const out: MirrorFeed[] = []
  if (CHAINS.mainnet.chainlink.nvdaUsd && c.MockFeedNVDA) out.push({ symbol: 'NVDA', source: CHAINS.mainnet.chainlink.nvdaUsd, target: c.MockFeedNVDA as `0x${string}` })
  if (CHAINS.mainnet.chainlink.ethUsd && c.MockFeedETH) out.push({ symbol: 'ETH', source: CHAINS.mainnet.chainlink.ethUsd, target: c.MockFeedETH as `0x${string}` })
  return out
}

const mirrors = (
  env.KEEPER_FEEDS
    ? (mirrorSchema.parse(JSON.parse(env.KEEPER_FEEDS)) as MirrorFeed[])
    : env.CHAIN_ID === 46630
      ? defaultRobinhoodTestnetMirrors()
      : []
) as MirrorFeed[]
const pushAbi = [{ type: 'function', name: 'push', stateMutability: 'nonpayable', inputs: [{ name: 'answer', type: 'int256' }, { name: 'updatedAt', type: 'uint256' }], outputs: [{ type: 'uint80' }] }] as const

let keeper: KeeperDeps | null = null
if (env.KEEPER_PRIVATE_KEY && mirrors.length > 0) {
  const chain = defineChain({ id: env.CHAIN_ID, name: `chain-${env.CHAIN_ID}`, nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [rpcUrl] } } })
  const pub = createPublicClient({ chain, transport: http(rpcUrl) })
  const wallet = createWalletClient({ account: privateKeyToAccount(env.KEEPER_PRIVATE_KEY as `0x${string}`), chain, transport: http(rpcUrl) })
  keeper = {
    readSource: env.ORACLE_RPC_URL
      ? createFeedReader(env.ORACLE_RPC_URL)
      : (async () => {
          throw new Error('ORACLE_RPC_URL is not set: Chainlink source feeds are disabled')
        }) as unknown as KeeperDeps['readSource'],
    readTarget: createFeedReader(rpcUrl),
    push: async (target, answer, updatedAt) => {
      const hash = await wallet.writeContract({ address: target, abi: pushAbi, functionName: 'push', args: [answer, updatedAt] })
      const receipt = await pub.waitForTransactionReceipt({ hash })
      if (receipt.status !== 'success') throw new Error(`push failed (tx ${hash})`)
      return hash
    },
    chainNowSec: async () => (await pub.getBlock()).timestamp,
    sourceNowSec: () => BigInt(Math.floor(Date.now() / 1000)),
    cfg: DEFAULT_KEEPER_CONFIG,
    mirrors,
  }
}
// Elysia Pro: the same Telegram bot links subscriber chats (/start <code>) and sends alerts 15 minutes before the public post.
const proBot = env.TELEGRAM_BOT_TOKEN ? new TelegramApi(env.TELEGRAM_BOT_TOKEN) : null
console.log(proBot ? 'worker: Telegram Pro alerts ON (chat linking and delivery to subscribers)' : 'worker: Telegram Pro alerts OFF (needs TELEGRAM_BOT_TOKEN)')

console.log(keeper ? `worker: testnet price keeper ON (${mirrors.map((m) => m.symbol).join(', ')})` : 'worker: testnet price keeper OFF (needs KEEPER_PRIVATE_KEY and mock feeds; testnet only)')
let lastKeeperAt = 0

console.log(
  daily
    ? `worker: daily prediction ON (from ${env.DAILY_PREDICTION_HOUR_UTC}:00 UTC, HYPE, 24h)`
    : 'worker: daily prediction OFF (needs commit/reveal, LLM_API_KEY and LLM_BASE_URL)',
)
console.log(
  ledgerReady
    ? `worker: commit/reveal ON (post mode ${env.X_POST_MODE}${publish ? `, cap ${env.X_LIVE_POST_CAP} posts, gap ${env.POST_INTERVAL_MINUTES} minutes, approval ${env.APPROVAL_MODE}` : ''})`
    : 'worker: commit/reveal OFF (needs AGENT_PRIVATE_KEY, ELYSIA_LEDGER_ADDRESS, PREIMAGE_KEY)',
)

let lastHousekeepingAt = 0
const HOUSEKEEPING_MS = 86_400_000
const MIN_AGENT_BALANCE_WEI = 5_000_000_000_000_000n // 0.005 HYPE

/** Once a day: prune old derived rows and report the database size against the free plan limit. */
async function housekeeping(): Promise<void> {
  const removed = await pruneOldData(db, {
    tradesDays: env.RETAIN_TRADES_DAYS,
    whalesDays: env.RETAIN_WHALES_DAYS,
    snapshotsDays: env.RETAIN_SNAPSHOTS_DAYS,
    alertsDays: env.RETAIN_ALERTS_DAYS,
    launchesDays: env.RETAIN_LAUNCHES_DAYS,
  })
  const total = Object.values(removed).reduce((a, n) => a + n, 0)
  const size = await checkDatabaseSize(db, env.DB_SIZE_WARN_MB, env.DB_SIZE_LIMIT_MB)
  const line = `worker: housekeeping: ${total} old rows removed, database ${size.mb.toFixed(0)} MB`
  if (size.level === 'ok') console.log(line)
  else console.error(`${line} (${size.level.toUpperCase()}: free plan limit is 500 MB, indexer pauses at ${env.DB_SIZE_LIMIT_MB} MB)`)

  // The agent pays gas in HYPE for every commit and reveal (about 0.0001 HYPE each).
  if (deps && (await deps.ledger.agentBalance()) < MIN_AGENT_BALANCE_WEI) console.error(`worker: agent wallet ${deps.ledger.agentAddress} is low on gas (below 0.005 HYPE)`)
}

/** One failing job must not stop the jobs after it. */
async function isolated(name: string, job: () => Promise<void>): Promise<void> {
  try {
    await job()
  } catch (e) {
    console.error(`worker: ${name} failed:`, e instanceof Error ? e.message : String(e))
  }
}

async function tick(): Promise<void> {
  // Reveals go first: they have a deadline on-chain, and nothing else may stand in front of them.
  if (deps) {
    await isolated('reveal', async () => {
      const revealed = await revealMatured(deps)
      if (revealed.length) console.log(`worker: revealed=${revealed.join(',')}`)
    })
  }
  if (Date.now() - lastHousekeepingAt >= HOUSEKEEPING_MS) {
    lastHousekeepingAt = Date.now()
    await housekeeping().catch((e) => console.error('worker: housekeeping failed:', e instanceof Error ? e.message : String(e)))
  }
  if (keeper && Date.now() - lastKeeperAt >= env.KEEPER_INTERVAL_SECONDS * 1000) {
    lastKeeperAt = Date.now()
    const res = await mirrorPrices(keeper)
    const notable = res.filter((r) => r.action === 'pushed' || r.action.endsWith('failed') || r.action.endsWith('error') || r.action === 'source_stale')
    if (notable.length) console.log(`worker: keeper: ${notable.map((r) => `${r.symbol}=${r.action}`).join(' ')}`)
  }
  if (market && Date.now() - lastMarketAt >= env.MARKET_INTERVAL_SECONDS * 1000) {
    lastMarketAt = Date.now()
    await recordMarketSnapshots(market).catch((e) => console.error('worker: price snapshot failed:', e instanceof Error ? e.message : String(e)))
  }
  // Not tied to the Telegram bot: the web alert stream reads the same rows.
  await isolated('alert release', async () => void (await releaseDueAlerts(db)))
  if (proBot) await isolated('Pro alerts', async () => {
    const d = await dispatchProAlerts(db, proBot)
    if (d.alerts) console.log(`worker: Pro alerts: ${d.alerts} alerts, ${d.sent} sent, ${d.failed} failed, ${d.skippedPublic} already public`)
  })
  if (reports) await isolated('daily reports', async () => {
    const r = await runDailyReports(reports)
    if (r.summary === 'queued' || r.summary === 'blocked') console.log(`worker: Stock Token summary: ${r.summary}`)
    if (r.pons === 'queued' || r.pons === 'blocked') console.log(`worker: Pons report: ${r.pons}`)
  })
  if (pulse) await isolated('pulse', async () => {
    const step = await runPulse(pulse)
    if (step === 'queued' || step === 'blocked' || step === 'error') console.log(`worker: pulse: ${step}`)
  })
  await isolated('publish', async () => {
    const posted = await publishDue(publishDeps)
    if (posted.length) console.log(`worker: posted=${posted.join(',')}`)
  })
  if (daily) await isolated('daily prediction', async () => {
    const step = await runDailyPrediction(daily)
    if (step === 'queued' || step === 'blocked' || step === 'no_data') console.log(`worker: daily prediction: ${step}`)
  })
}

let stopping = false
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => (stopping = true))

// Pro bot long polling runs apart from the main loop, so chat linking feels immediate (it does not wait for LOOP_SECONDS).
if (proBot) {
  void (async () => {
    while (!stopping) {
      try {
        await pollTelegram(db, proBot, 25)
      } catch (e) {
        console.error('worker: Telegram polling failed:', e instanceof Error ? e.message : String(e))
        await new Promise((r) => setTimeout(r, 5000))
      }
    }
  })()
}

while (!stopping) {
  try {
    await tick()
  } catch (e) {
    console.error('worker: cycle failed:', e instanceof Error ? e.message : String(e))
  }
  await new Promise((r) => setTimeout(r, env.LOOP_SECONDS * 1000))
}

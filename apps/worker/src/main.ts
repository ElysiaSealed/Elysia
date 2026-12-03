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
import { OpenAiCompatibleLlm, pricingFromEnv } from './llm'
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
    CHAIN_ID: z.coerce.number().int().default(CHAINS.mainnet.id),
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
    /** Batas jumlah post live sepanjang masa di database ini. 0 = tidak ada post live; 'unlimited' = tanpa batas (dinyalakan saat launch). */
    X_LIVE_POST_CAP: z.union([z.literal('unlimited'), z.coerce.number().int().min(0)]).default(0),
    /** Jeda minimum antar post live (menit). Arahan head dev: 30. */
    POST_INTERVAL_MINUTES: z.coerce.number().int().min(1).default(30),
    /** Approved live posts older than this (hours since creation) are rejected instead of sent. */
    POST_MAX_AGE_HOURS: z.coerce.number().int().min(1).default(12),
    /** Jenis post yang boleh keluar ke X, dipisah koma (mis. daily_summary,pons_report). Kosong = semua jenis. */
    X_POST_KINDS: z.string().optional(),
    /** all = semua post menunggu persetujuan manusia (30 hari pertama, brief); risky = hanya yang berisiko (sponsored, balasan, laporan risiko, yang diblokir). */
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
    /** Pulse: satu post dari peristiwa nyata (graduation/launch Pons, harga Stock Token) paling cepat tiap PULSE_INTERVAL_MINUTES. Default mati; jenis antrian "pulse" harus ada di X_POST_KINDS agar terbit ke X. */
    PULSE_ENABLED: z.enum(['true', 'false']).default('false'),
    PULSE_INTERVAL_MINUTES: z.coerce.number().int().min(1).default(30),
    /** Prediction of the Day: hanya berjalan bila LLM_API_KEY ada (mock LLM tidak boleh meng-commit apa pun on-chain). */
    /** Kanal cadangan publik; tanpa keduanya tidak ada Telegram dari worker. */
    TELEGRAM_BOT_TOKEN: z.string().optional(),
    TELEGRAM_CHAT_ID: z.string().optional(),
    LLM_API_KEY: z.string().optional(),
    LLM_BASE_URL: z.string().url().optional(),
    LLM_MODEL_SMALL: z.string().default('mimo-v2.6-flash'),
    LLM_MODEL_LARGE: z.string().default('mimo-v2.6-pro'),
    DAILY_PREDICTION_HOUR_UTC: z.coerce.number().int().min(0).max(23).default(9),
    /** Ringkasan harian Stock Token dan laporan Pons: jam UTC paling awal dibuat (antrian persetujuan, tanpa commit on-chain). */
    DAILY_SUMMARY_HOUR_UTC: z.coerce.number().int().min(0).max(23).default(13),
    PONS_REPORT_HOUR_UTC: z.coerce.number().int().min(0).max(23).default(15),
    /** JSON [{"symbol":"NVDA","asset":"0x..","feed":"0x.."}] feed Chainlink Stock Token (RPC oracle); kosong = Stock Token mainnet (NVDA). */
    SUMMARY_ASSETS: z.string().optional(),
    MARKET_INTERVAL_SECONDS: z.coerce.number().int().min(60).default(600),
    /** Selisih DEX vs oracle: pool Uniswap v4 NVDA/USDG terdalam dipilih otomatis; DEX_POOL_ID mengunci satu pool (0x + 64 heks). Kedalaman minimum dalam USDG. */
    DEX_POOL_ID: z.string().regex(/^0x[0-9a-fA-F]{64}$/).optional().or(z.literal('')),
    DEX_MIN_DEPTH_USDG: z.coerce.number().positive().default(1000),
    /** Keeper harga TESTNET: wallet sendiri (bukan agent) yang mendorong round ke feed tiruan. Kosong = nonaktif. */
    KEEPER_PRIVATE_KEY: optionalPrivateKey,
    /** JSON [{"symbol":"NVDA","source":"0x..mainnet","target":"0x..mock"}]; kosong = feed tiruan di addresses/testnet.json (CHAIN_ID=46630). */
    KEEPER_FEEDS: z.string().optional(),
    /** RPC tempat feed Chainlink/Uniswap legacy dibaca (Robinhood). Tanpa default: laporan Stock Token, snapshot pasar, dan mirror Chainlink nonaktif sampai diisi eksplisit. */
    ORACLE_RPC_URL: z.string().url().optional(),
    KEEPER_INTERVAL_SECONDS: z.coerce.number().int().min(60).default(300),
  })
  .parse(process.env)

// Fails at startup on a missing RPC (non-mainnet chain) or a chain id / RPC mismatch.
const rpcUrl = resolveRpcUrl(env.CHAIN_ID, env.RPC_URL)

configureRiskGuard({ approvalMode: env.APPROVAL_MODE })
configurePostGap(env.POST_INTERVAL_MINUTES * 60_000)

// Mode live hanya diaktifkan pemilik proyek (env di dashboard) dan butuh kredensial X lengkap.
const xCreds = env.X_API_KEY && env.X_API_SECRET && env.X_ACCESS_TOKEN && env.X_ACCESS_SECRET
  ? { apiKey: env.X_API_KEY, apiSecret: env.X_API_SECRET, accessToken: env.X_ACCESS_TOKEN, accessSecret: env.X_ACCESS_SECRET }
  : null
if (env.X_POST_MODE === 'live' && env.X_POST_ENABLED && !xCreds) throw new Error('X_POST_MODE=live butuh X_API_KEY, X_API_SECRET, X_ACCESS_TOKEN, X_ACCESS_SECRET')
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

// Kanal cadangan publik (Telegram) dan penerbit X tidak butuh ledger: post data (pulse, laporan) terbit walau commit/reveal nonaktif.
const backup = env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID ? new TelegramBot(env.TELEGRAM_BOT_TOKEN, env.TELEGRAM_CHAT_ID) : undefined
const publishDeps: PublishDeps = { db, ...(publish ? { publish } : {}), ...(backup ? { backup } : {}) }

// Commit/reveal aktif hanya jika kunci agent, alamat ledger, dan kunci enkripsi semuanya ada.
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

// Satu klien LLM untuk semua pekerjaan (prediksi dan laporan). Tanpa LLM_API_KEY tidak ada yang dibuat (mock tidak boleh memposting).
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

// Ringkasan harian Stock Token dan laporan Pons V2: data indexer/oracle -> LLM -> RiskGuard -> antrian persetujuan. Tanpa commit on-chain,
// jadi hanya butuh LLM (bukan kunci agent). Mode post tetap dry; post publik butuh izin pemilik.
const summaryAssetsSchema = z.array(z.object({ symbol: z.string().min(1), asset: z.string().regex(/^0x[0-9a-fA-F]{40}$/), feed: z.string().regex(/^0x[0-9a-fA-F]{40}$/) }))
const stockAssets = (
  env.SUMMARY_ASSETS ? summaryAssetsSchema.parse(JSON.parse(env.SUMMARY_ASSETS)) : MAINNET_ORACLE_ASSETS.filter((a) => a.symbol !== 'ETH')
) as { symbol: string; asset: `0x${string}`; feed: `0x${string}` }[]
// Sumber harga DEX (Uniswap v4 mainnet) dipakai bersama oleh laporan harian dan snapshot pasar.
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
    ? `worker: laporan harian AKTIF (ringkasan Stock Token ${env.DAILY_SUMMARY_HOUR_UTC}:00 UTC, laporan Pons ${env.PONS_REPORT_HOUR_UTC}:00 UTC)`
    : 'worker: laporan harian NONAKTIF (butuh Robinhood CHAIN_ID, LLM_API_KEY, LLM_BASE_URL, dan ORACLE_RPC_URL)',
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
console.log(pulse ? `worker: pulse AKTIF (satu post tiap ${env.PULSE_INTERVAL_MINUTES} menit bila ada topik baru)` : 'worker: pulse NONAKTIF')

// Snapshot harga oracle dan DEX untuk kartu "Stock Token movers" di web (tanpa LLM). Mainnet read-only; tanpa kunci.
const market: MarketDeps | null = oracleRpcUrl
  ? {
      db,
      history: createFeedHistory(oracleRpcUrl),
      ...(dexSource ? { dex: dexSource } : {}),
      assets: stockAssets,
      retentionMs: 8 * 24 * 3600_000,
    }
  : null
console.log(market ? `worker: snapshot harga AKTIF (${stockAssets.map((a) => a.symbol).join(', ')} tiap ${env.MARKET_INTERVAL_SECONDS} dtk)` : 'worker: snapshot harga NONAKTIF (butuh ORACLE_RPC_URL)')
let lastMarketAt = 0

// Keeper harga testnet: menyalin harga Chainlink mainnet ke feed tiruan agar reveal prediksi bisa berjalan.
const mirrorSchema = z.array(z.object({ symbol: z.string(), source: z.string().regex(/^0x[0-9a-fA-F]{40}$/), target: z.string().regex(/^0x[0-9a-fA-F]{40}$/) }))

/** Default mirrors untuk Robinhood testnet (46630): NVDA + ETH dari Chainlink mainnet. */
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
      if (receipt.status !== 'success') throw new Error(`push gagal (tx ${hash})`)
      return hash
    },
    chainNowSec: async () => (await pub.getBlock()).timestamp,
    sourceNowSec: () => BigInt(Math.floor(Date.now() / 1000)),
    cfg: DEFAULT_KEEPER_CONFIG,
    mirrors,
  }
}
// Elysia Pro: bot Telegram yang sama menautkan chat pelanggan (/start <kode>) dan mengirim alert 15 menit sebelum post publik.
const proBot = env.TELEGRAM_BOT_TOKEN ? new TelegramApi(env.TELEGRAM_BOT_TOKEN) : null
console.log(proBot ? 'worker: alert Pro Telegram AKTIF (tautan chat + pengiriman ke pelanggan)' : 'worker: alert Pro Telegram NONAKTIF (butuh TELEGRAM_BOT_TOKEN)')

console.log(keeper ? `worker: keeper harga testnet AKTIF (${mirrors.map((m) => m.symbol).join(', ')})` : 'worker: keeper harga testnet NONAKTIF (butuh KEEPER_PRIVATE_KEY dan feed tiruan; hanya testnet)')
let lastKeeperAt = 0

console.log(
  daily
    ? `worker: daily prediction ON (from ${env.DAILY_PREDICTION_HOUR_UTC}:00 UTC, HYPE, 24h)`
    : 'worker: daily prediction OFF (needs commit/reveal, LLM_API_KEY and LLM_BASE_URL)',
)
console.log(
  ledgerReady
    ? `worker: commit/reveal aktif (mode post ${env.X_POST_MODE}${publish ? `, batas ${env.X_LIVE_POST_CAP} post, jeda ${env.POST_INTERVAL_MINUTES} menit, persetujuan ${env.APPROVAL_MODE}` : ''})`
    : 'worker: commit/reveal NONAKTIF (butuh AGENT_PRIVATE_KEY, ELYSIA_LEDGER_ADDRESS, PREIMAGE_KEY)',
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
    await recordMarketSnapshots(market).catch((e) => console.error('worker: snapshot harga gagal:', e instanceof Error ? e.message : String(e)))
  }
  // Not tied to the Telegram bot: the web alert stream reads the same rows.
  await isolated('alert release', async () => void (await releaseDueAlerts(db)))
  if (proBot) await isolated('Pro alerts', async () => {
    const d = await dispatchProAlerts(db, proBot)
    if (d.alerts) console.log(`worker: alert Pro: ${d.alerts} alert, ${d.sent} terkirim, ${d.failed} gagal, ${d.skippedPublic} sudah publik`)
  })
  if (reports) await isolated('daily reports', async () => {
    const r = await runDailyReports(reports)
    if (r.summary === 'queued' || r.summary === 'blocked') console.log(`worker: ringkasan Stock Token: ${r.summary}`)
    if (r.pons === 'queued' || r.pons === 'blocked') console.log(`worker: laporan Pons: ${r.pons}`)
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
    if (step === 'queued' || step === 'blocked' || step === 'no_data') console.log(`worker: prediksi harian: ${step}`)
  })
}

let stopping = false
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => (stopping = true))

// Long polling bot Pro berjalan terpisah dari siklus utama, supaya penautan chat terasa langsung (bukan menunggu LOOP_SECONDS).
if (proBot) {
  void (async () => {
    while (!stopping) {
      try {
        await pollTelegram(db, proBot, 25)
      } catch (e) {
        console.error('worker: polling Telegram gagal:', e instanceof Error ? e.message : String(e))
        await new Promise((r) => setTimeout(r, 5000))
      }
    }
  })()
}

while (!stopping) {
  try {
    await tick()
  } catch (e) {
    console.error('worker: siklus gagal:', e instanceof Error ? e.message : String(e))
  }
  await new Promise((r) => setTimeout(r, env.LOOP_SECONDS * 1000))
}

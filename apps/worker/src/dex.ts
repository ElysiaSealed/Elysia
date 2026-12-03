import { createPublicClient, encodeAbiParameters, hexToBigInt, http, keccak256, numberToHex, parseAbi, parseAbiItem, type Address, type Hex } from 'viem'

/**
 * Stock Token DEX price from Uniswap v4 pools (PoolManager) without periphery contracts: the PoolKey is found from the
 * `Initialize` event, depth and price are read from PoolManager storage (`extsload`, same as the v4 StateLibrary).
 * The result is only used for comparison with the Chainlink oracle; implausible data becomes null (never guessed).
 */

/** `mapping(PoolId => Pool.State) _pools` is at PoolManager slot 6 (StateLibrary.POOLS_SLOT). */
export const POOLS_SLOT = 6n
const Q96 = 1n << 96n
const MASK_160 = (1n << 160n) - 1n

export const initializeEvent = parseAbiItem(
  'event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)',
)
const managerAbi = parseAbi(['function extsload(bytes32 slot) view returns (bytes32)'])
const erc20Abi = parseAbi(['function decimals() view returns (uint8)'])

/** Base slot of a pool's `Pool.State`: keccak256(abi.encode(poolId, POOLS_SLOT)). */
export const poolStateSlot = (poolId: Hex): bigint => hexToBigInt(keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }], [poolId, POOLS_SLOT])))

const word = (n: bigint): Hex => numberToHex(n, { size: 32 })

export interface Slot0 {
  sqrtPriceX96: bigint
  tick: number
}

/** slot0 (from the lowest bit): sqrtPriceX96 (160) | tick (24, signed) | protocolFee (24) | lpFee (24). */
export function decodeSlot0(w: Hex): Slot0 {
  const v = hexToBigInt(w)
  const sqrtPriceX96 = v & MASK_160
  let tick = Number((v >> 160n) & 0xffffffn)
  if (tick >= 1 << 23) tick -= 1 << 24
  return { sqrtPriceX96, tick }
}

export interface DexClient {
  head(): Promise<bigint>
  /** Ids of pools initialised with this currency pair (currency0 < currency1) in the block range. */
  initializedPools(currency0: Address, currency1: Address, fromBlock: bigint, toBlock: bigint): Promise<Hex[]>
  extsload(slot: Hex): Promise<Hex>
  decimals(token: Address): Promise<number>
}

/** Real client. The RPC limits a single `getLogs` (10 million blocks on the Robinhood RPC), so the scan is split into windows. */
export function createDexClient(rpcUrl: string, poolManager: Address): DexClient {
  // 30 s timeout (viem default is 10 s): getLogs over a 9 million block window can be slow from a hosting server.
  const pub = createPublicClient({ transport: http(rpcUrl, { timeout: 30_000, retryCount: 3 }) })
  return {
    head: () => pub.getBlockNumber(),
    async initializedPools(currency0, currency1, fromBlock, toBlock) {
      const logs = await pub.getLogs({ address: poolManager, event: initializeEvent, args: { currency0, currency1 }, fromBlock, toBlock })
      return logs.map((l) => l.args.id!)
    },
    extsload: (slot) => pub.readContract({ address: poolManager, abi: managerAbi, functionName: 'extsload', args: [slot] }),
    decimals: (token) => pub.readContract({ address: token, abi: erc20Abi, functionName: 'decimals' }),
  }
}

/** All asset/USDG pools (v4 currency order: the lower address = currency0). */
export async function discoverPools(c: DexClient, asset: Address, usdg: Address, windowBlocks = 2_000_000n): Promise<Hex[]> {
  const [c0, c1] = BigInt(usdg) < BigInt(asset) ? [usdg, asset] : [asset, usdg]
  const head = await c.head()
  // Small windows, low parallelism and retries with a delay: the RPC rejects large getLogs requests from hosting servers
  // ("RPC Request failed" on Railway), although they succeed locally.
  const windows: [bigint, bigint][] = []
  for (let to = head; ; to -= windowBlocks) {
    const from = to - windowBlocks + 1n > 0n ? to - windowBlocks + 1n : 0n
    windows.push([from, to])
    if (from === 0n) break
  }
  const found = await mapLimit(windows, 4, ([from, to]) => retry(() => c.initializedPools(c0, c1, from, to)))
  return [...new Set(found.flat())]
}

/** Repeat `fn` when it fails (increasing delay). The last error is thrown. */
async function retry<T>(fn: () => Promise<T>, attempts = 4, baseDelayMs = 400): Promise<T> {
  let last: unknown
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn()
    } catch (e) {
      last = e
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, baseDelayMs * (i + 1)))
    }
  }
  throw last
}

export interface PoolSnapshot {
  poolId: Hex
  sqrtPriceX96: bigint
  tick: number
  liquidity: bigint
}

export async function readPool(c: DexClient, poolId: Hex): Promise<PoolSnapshot> {
  const base = poolStateSlot(poolId)
  const [s0, liq] = await Promise.all([c.extsload(word(base)), c.extsload(word(base + 3n))])
  const slot0 = decodeSlot0(s0)
  return { poolId, ...slot0, liquidity: hexToBigInt(liq) & ((1n << 128n) - 1n) }
}

/**
 * Virtual depth in the smallest USDG unit at the current price (liquidity active at the current tick):
 * x = L / sqrtP when USDG = currency0, y = L * sqrtP when USDG = currency1. Used only to pick a pool.
 */
export function usdgDepthRaw(s: Pick<PoolSnapshot, 'sqrtPriceX96' | 'liquidity'>, usdgIsCurrency0: boolean): bigint {
  if (s.sqrtPriceX96 === 0n) return 0n
  return usdgIsCurrency0 ? (s.liquidity * Q96) / s.sqrtPriceX96 : (s.liquidity * s.sqrtPriceX96) / Q96
}

const pow10 = (n: number) => 10n ** BigInt(n)

/** Price of 1 asset token in USD with 8 decimals, treating USDG as $1. From bigint (no float). */
export function assetPriceE8(sqrtPriceX96: bigint, assetDecimals: number, usdgDecimals: number, usdgIsCurrency0: boolean): bigint {
  if (sqrtPriceX96 === 0n) return 0n
  const e = 8 + assetDecimals - usdgDecimals // scale from the smallest unit to USD e8
  const scale = (n: bigint) => (e >= 0 ? n * pow10(e) : n / pow10(-e))
  const sq = sqrtPriceX96 * sqrtPriceX96
  // USDG = currency0: price (token1/token0) = (sqrtP/Q96)^2 = asset per USDG, so USDG per asset = Q96^2 / sqrtP^2.
  // USDG = currency1: price = sqrtP^2 / Q96^2 = USDG per asset.
  return usdgIsCurrency0 ? scale(Q96 * Q96) / sq : scale(sq) / (Q96 * Q96)
}

export interface DexQuote {
  priceE8: bigint
  poolId: Hex
  /** Virtual depth of the chosen pool, in whole USDG. */
  depthUsdg: string
  /** Number of asset/USDG pools examined. */
  poolsChecked: number
}

export interface DexConfig {
  usdg: Address
  usdgDecimals: number
  /** Minimum depth (whole USDG) for a pool to count as a meaningful market. */
  minDepthUsdg: number
  /** Pin a specific pool (skips scanning and selection). */
  poolIdOverride?: Hex
}

/** Run `fn` on every item with limited parallelism (a public RPC is not for hundreds of simultaneous requests). */
async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++
        out[i] = await fn(items[i]!)
      }
    }),
  )
  return out
}

/**
 * DEX price of one asset: the asset/USDG pool with the greatest depth (at least `minDepthUsdg`). Null when there is no pool,
 * none is deep enough, or the data cannot be read. Pools that fail to read are skipped.
 */
export async function quoteAsset(c: DexClient, cfg: DexConfig, asset: Address, knownPools?: Hex[]): Promise<(DexQuote & { pools: Hex[] }) | null> {
  const usdgIsCurrency0 = BigInt(cfg.usdg) < BigInt(asset)
  const pools = cfg.poolIdOverride ? [cfg.poolIdOverride] : (knownPools ?? (await discoverPools(c, asset, cfg.usdg)))
  if (pools.length === 0) return null

  const assetDecimals = await retry(() => c.decimals(asset))
  const snaps = (
    await mapLimit(pools, 8, async (id) => {
      try {
        return await retry(() => readPool(c, id), 2, 200)
      } catch {
        return null
      }
    })
  ).filter((s): s is PoolSnapshot => s !== null && s.sqrtPriceX96 > 0n && s.liquidity > 0n)

  const min = BigInt(cfg.minDepthUsdg) * pow10(cfg.usdgDecimals)
  let best: { snap: PoolSnapshot; depth: bigint } | null = null
  for (const s of snaps) {
    const depth = usdgDepthRaw(s, usdgIsCurrency0)
    if (depth >= min && (!best || depth > best.depth)) best = { snap: s, depth }
  }
  if (!best) return null
  const priceE8 = assetPriceE8(best.snap.sqrtPriceX96, assetDecimals, cfg.usdgDecimals, usdgIsCurrency0)
  if (priceE8 <= 0n) return null
  return { priceE8, poolId: best.snap.poolId, depthUsdg: (best.depth / pow10(cfg.usdgDecimals)).toString(), poolsChecked: snaps.length, pools }
}

/** Gap between DEX and oracle in bps (integer, truncated toward zero). Positive = DEX above the oracle. */
export function dexGapBps(dexPriceE8: bigint, oracleAnswer: bigint, oracleDecimals: number): number | null {
  if (oracleAnswer <= 0n || dexPriceE8 <= 0n) return null
  const oracleE8 = oracleDecimals >= 8 ? oracleAnswer / pow10(oracleDecimals - 8) : oracleAnswer * pow10(8 - oracleDecimals)
  if (oracleE8 <= 0n) return null
  return Number(((dexPriceE8 - oracleE8) * 10_000n) / oracleE8)
}

/** A larger gap is treated as implausible DEX data (thin or distorted pool) and dropped, not reported. */
export const MAX_PLAUSIBLE_GAP_BPS = 2000


/**
 * DEX quote source for the worker: the pool list per asset is cached for 24 hours (scanning events needs a dozen or so RPC
 * requests), while depth and price are re-read on every call. Failure = null (the summary does not discuss the DEX).
 */
export type DexSource = (asset: Address) => Promise<DexQuote | null>

export function makeDexSource(c: DexClient, cfg: DexConfig, ttlMs = 24 * 3_600_000, now: () => number = Date.now): DexSource {
  const cache = new Map<string, { pools: Hex[]; at: number }>()
  return async (asset) => {
    const key = asset.toLowerCase()
    const hit = cache.get(key)
    const known = hit && now() - hit.at < ttlMs ? hit.pools : undefined
    const q = await quoteAsset(c, cfg, asset, known)
    if (!q) return null
    if (!known) cache.set(key, { pools: q.pools, at: now() })
    const { pools: _pools, ...quote } = q
    return quote
  }
}

// Source: verified with eth_chainId / eth_getCode on 2026-10-30; mainnet addresses updated 2026-10-31.
// NVDA Stock Token mainnet: 0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC (api.robinhood.com/rhj/assets, 18 decimals);
// deliberately not listed here because the paired asset is a deploy parameter, not a hardcoded value.
// A null address is NOT verified: never fill it with a guess.
export interface ChainConfig {
  readonly id: number
  readonly name: string
  readonly rpc: string
  /** Explorer base URL, no trailing slash (e.g. https://robinhoodchain.blockscout.com). */
  readonly explorer: string
  /** Path between the explorer base and a transaction hash. '/tx/' on Robinhood, '/transaction/' on Elysium. */
  readonly explorerTxPath: string
  readonly faucet: string | null
  readonly nativeCurrency: { readonly symbol: string; readonly name: string; readonly decimals: number }
  readonly pons: { readonly factory: `0x${string}` | null; readonly hook: `0x${string}` | null; readonly graduationExecutor: `0x${string}` | null }
  readonly chainlink: { readonly ethUsd: `0x${string}` | null; readonly nvdaUsd: `0x${string}` | null }
  readonly usdg: `0x${string}` | null
  /** Native USDC (6 decimals). Only set for Elysium mainnet. */
  readonly usdc?: `0x${string}` | null
  readonly uniswapV4: { readonly poolManager: `0x${string}` | null }
  /** Wrapped native token. Only set for Elysium mainnet. */
  readonly whype?: `0x${string}`
  /** Launchpads recognised by the hook of their Uniswap v4 style pools. */
  readonly launchpads?: readonly Launchpad[]
}

export interface Launchpad {
  readonly name: 'montra' | 'ascend' | 'eleos'
  readonly poolManager: `0x${string}`
  readonly hook: `0x${string}`
}

const unknownAddrs = {
  chainlink: { ethUsd: null, nvdaUsd: null },
  usdg: null,
  uniswapV4: { poolManager: null },
} as const
const nativeEth = { symbol: 'ETH', name: 'Ether', decimals: 18 } as const

export const CHAINS = {
  testnet: {
    id: 46630, // eth_chainId = 0xb626 (matches the brief)
    name: 'Robinhood Chain Testnet',
    rpc: 'https://rpc.testnet.chain.robinhood.com',
    explorer: 'https://explorer.testnet.chain.robinhood.com',
    explorerTxPath: '/tx/',
    faucet: 'https://faucet.testnet.chain.robinhood.com',
    nativeCurrency: nativeEth,
    // The example factory from the brief (Bitquery) has no code on testnet.
    pons: { factory: null, hook: null, graduationExecutor: null },
    ...unknownAddrs,
  },
  mainnet: {
    id: 4663, // eth_chainId = 0x1237
    name: 'Robinhood Chain',
    rpc: 'https://rpc.mainnet.chain.robinhood.com',
    explorer: 'https://robinhoodchain.blockscout.com',
    explorerTxPath: '/tx/',
    faucet: null,
    nativeCurrency: nativeEth,
    // Pons V2: docs.ponsfamily.com/v2; on-chain hook.factory() equals this factory. All have code (cast code, 2026-10-31).
    pons: {
      factory: '0x7eD598BcEf8bd9Edd8C97A195C6d13f40801EC7e',
      hook: '0xE5e702641Ea86F4ae6cC3cDaeD2B886f976Be044',
      graduationExecutor: '0xC7819B64A1dAECD7eC19856d026cb14EfBd89046',
    },
    // Chainlink: reference-data-directory (official docs.chain.link list), description()/decimals() checked on-chain.
    chainlink: {
      ethUsd: '0x78F3556b67E17Df817D51Ef5a990cDaF09E8d3A9',
      nvdaUsd: '0x379EC4f7C378F34a1B47E4F3cbeBCbAC3E8E9F15',
    },
    // USDG (6 decimals): docs.robinhood.com/chain/contracts. PoolManager: on-chain hook.poolManager() (not in Robinhood docs yet).
    usdg: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168',
    uniswapV4: { poolManager: '0x8366a39CC670B4001A1121B8F6A443A643e40951' },
  },
  // Elysium (Kinetiq L2 on Hyperliquid, gas: HYPE). Source: elysium.kinetiq.xyz/docs; eth_chainId checked 2026-12-03.
  // WARNING: viem's built-in "elysium" chains are 1338/1339 (Vulcan Forged), NOT these.
  // No Pons, Chainlink or USDG here: those stay null.
  elysium: {
    id: 99901, // 0x1863d
    name: 'Elysium',
    rpc: 'https://rpc.elysium.kinetiq.xyz',
    explorer: 'https://elysium.kinetiq.xyz/explorer',
    explorerTxPath: '/transaction/',
    faucet: null,
    nativeCurrency: { symbol: 'HYPE', name: 'HYPE', decimals: 18 },
    pons: { factory: null, hook: null, graduationExecutor: null },
    ...unknownAddrs,
    usdc: '0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65', // symbol/decimals/code checked on-chain 2026-12-03
    whype: '0xbA876237B0F021A6c6D852d6c26E107997cC5E81',
    uniswapV4: { poolManager: '0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1' },
    // Names: docs.bitquery.io "Elysium Launchpads API" (third party, no official launchpad docs found).
    // Checked on-chain 2026-12-03: each hook's poolManager() returns the PoolManager listed and it initialises pools.
    launchpads: [
      { name: 'montra', poolManager: '0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1', hook: '0x6b1216a40b65c83e9c9e18a562c446697b8cf8ec' },
      { name: 'ascend', poolManager: '0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1', hook: '0xe0def4221b9840a610d4e7d55812a79a6431a8ec' },
      { name: 'eleos', poolManager: '0x5c54a7293d96b11a29a0256ee8dfdbc3059637da', hook: '0x8680965555dcea2a4c0ed3a29e59a8aa424e6acc' },
    ],
  },
  elysiumTestnet: {
    id: 99801, // 0x185d9
    name: 'Elysium Testnet',
    rpc: 'https://testnet-rpc.elysium.kinetiq.xyz',
    explorer: 'https://elysium.kinetiq.xyz/testnet-explorer',
    explorerTxPath: '/transaction/',
    faucet: 'https://elysium.kinetiq.xyz/testnet-faucet',
    nativeCurrency: { symbol: 'HYPE', name: 'HYPE', decimals: 18 },
    pons: { factory: null, hook: null, graduationExecutor: null },
    ...unknownAddrs,
  },
} as const satisfies Record<string, ChainConfig>

export type NetworkName = keyof typeof CHAINS

// ── Helpers ──────────────────────────────────────────────────────────────────

/** chainId to API slug. The slug is used by the ?chain= parameter and the CHAIN_SLUG env var. */
export const CHAIN_ID_TO_SLUG: Readonly<Record<number, string>> = {
  4663: 'robinhood',
  46630: 'robinhood',  // the testnet service also serves slug 'robinhood' so ?chain=robinhood works on testnet
  99901: 'elysium',
  99801: 'elysium-testnet',
}

/** Chain slug for a chain ID. Fails closed: an unknown chain ID throws instead of falling back to another chain. */
export function chainSlug(chainId: number): string {
  const slug = CHAIN_ID_TO_SLUG[chainId]
  if (!slug) throw new Error(`Unknown chain ID ${chainId}: no chain slug is configured for it`)
  return slug
}

/** Full explorer URL of a transaction (the format differs per chain). */
export function explorerTxUrl(chain: ChainConfig, hash: string): string {
  return `${chain.explorer}${chain.explorerTxPath}${hash}`
}

/** Full explorer URL of a contract address page. */
export function explorerAddrUrl(chain: ChainConfig, address: string): string {
  return `${chain.explorer}/address/${address}`
}

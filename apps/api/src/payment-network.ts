import { CHAINS } from '@elysia/shared'

export interface PaymentNetwork {
  chainId: number
  /** Payment stablecoin (6 decimals): USDC on Elysium, USDG on Robinhood Chain. The name is kept for existing callers. */
  usdg: `0x${string}`
  currency: 'USDG' | 'USDC'
  rpcUrl: string
  /** Network data for wallet_addEthereumChain on the web. */
  chain: { name: string; rpcUrl: string; explorerUrl: string; nativeSymbol: string }
}

export interface PaymentNetworkEnv {
  PAYMENT_CHAIN_ID: number
  /** Payment token address. Only needed on the Robinhood testnet; on mainnets it must be empty or the official token. */
  PAYMENT_USDG_ADDRESS?: string | undefined
  PAYMENT_RPC_URL?: string | undefined
  /** Old name of the payment RPC; used on Robinhood mainnet only. */
  ASK_RPC_URL?: string | undefined
}

/**
 * Network where Ask Elysia and Pro are paid: Elysium 99901 with USDC, or Robinhood Chain 4663 with USDG, each with the
 * official token from chains.ts. Any other token there is rejected at startup, so a fake token can never count as a valid
 * payment. The Robinhood testnet 46630 is for testing only and requires an explicit test token address.
 * Returns undefined when the token is not known yet (the feature answers 503).
 */
export function resolvePaymentNetwork(env: PaymentNetworkEnv): PaymentNetwork | undefined {
  // Explicit list: other chains in CHAINS must not become payment networks by being added there.
  const supported = [CHAINS.elysium, CHAINS.mainnet, CHAINS.testnet]
  const net = supported.find((c) => c.id === env.PAYMENT_CHAIN_ID)
  if (!net) throw new Error(`PAYMENT_CHAIN_ID ${env.PAYMENT_CHAIN_ID} is not supported (use ${supported.map((c) => c.id).join(', ')})`)
  const isElysium = net.id === CHAINS.elysium.id
  const official = isElysium ? CHAINS.elysium.usdc : net.id === CHAINS.mainnet.id ? CHAINS.mainnet.usdg : undefined
  const currency = isElysium ? 'USDC' : 'USDG'
  const configured = env.PAYMENT_USDG_ADDRESS as `0x${string}` | undefined
  if (official && configured && configured.toLowerCase() !== official.toLowerCase()) {
    throw new Error(`PAYMENT_USDG_ADDRESS on chain ${net.id} must be the official ${currency}; leave this variable empty`)
  }
  const usdg = official ?? configured
  if (!usdg) return undefined
  return {
    chainId: net.id,
    usdg,
    currency,
    rpcUrl: env.PAYMENT_RPC_URL ?? (net.id === CHAINS.mainnet.id ? env.ASK_RPC_URL : undefined) ?? net.rpc,
    chain: { name: net.name, rpcUrl: net.rpc, explorerUrl: net.explorer, nativeSymbol: net.nativeCurrency.symbol },
  }
}

import { CHAINS } from '@elysia/shared'

export interface PaymentNetwork {
  chainId: number
  usdg: `0x${string}`
  rpcUrl: string
  /** Network data for wallet_addEthereumChain on the web. */
  chain: { name: string; rpcUrl: string; explorerUrl: string }
}

export interface PaymentNetworkEnv {
  PAYMENT_CHAIN_ID: number
  PAYMENT_USDG_ADDRESS?: string | undefined
  PAYMENT_RPC_URL?: string | undefined
  /** Old name of the mainnet payment RPC; used on mainnet only. */
  ASK_RPC_URL?: string | undefined
}

/**
 * Network where Ask Elysia and Pro are paid. Default and production path: mainnet 4663 with the official USDG from chains.ts.
 * Testnet 46630 is for testing only and requires an explicit test token address. On mainnet, any address other than the
 * official USDG is rejected at startup, so a fake token can never count as a valid payment.
 * Returns undefined when USDG is not known yet (the feature answers 503).
 */
export function resolvePaymentNetwork(env: PaymentNetworkEnv): PaymentNetwork | undefined {
  // Explicit list: other chains in CHAINS must not become payment networks by being added there.
  const net = [CHAINS.mainnet, CHAINS.testnet].find((c) => c.id === env.PAYMENT_CHAIN_ID)
  if (!net) throw new Error(`PAYMENT_CHAIN_ID ${env.PAYMENT_CHAIN_ID} is not supported (use ${CHAINS.mainnet.id} or ${CHAINS.testnet.id})`)
  const isMainnet = net.id === CHAINS.mainnet.id
  const configured = env.PAYMENT_USDG_ADDRESS as `0x${string}` | undefined
  if (isMainnet && configured && configured.toLowerCase() !== CHAINS.mainnet.usdg.toLowerCase()) {
    throw new Error('PAYMENT_USDG_ADDRESS on mainnet must be the official USDG; leave this variable empty')
  }
  const usdg = isMainnet ? CHAINS.mainnet.usdg : configured
  if (!usdg) return undefined
  return {
    chainId: net.id,
    usdg,
    rpcUrl: env.PAYMENT_RPC_URL ?? (isMainnet ? env.ASK_RPC_URL : undefined) ?? net.rpc,
    chain: { name: net.name, rpcUrl: net.rpc, explorerUrl: net.explorer },
  }
}

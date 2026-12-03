import { CHAINS } from '@elysia/shared'

const strip = (u: string) => u.replace(/\/+$/, '').toLowerCase()

/** Chains that have a default RPC: Elysium (ledger) and Robinhood Chain mainnet. */
const DEFAULT_RPC_CHAINS = [CHAINS.elysium, CHAINS.mainnet]

/**
 * RPC for the chain the worker runs on. Chains in DEFAULT_RPC_CHAINS fall back to their configured RPC; any other chain needs an
 * explicit RPC_URL. An explicit URL that is the known RPC of a different chain is rejected (chain id / RPC mismatch).
 * Offline check only: it cannot know the chain id of an unknown URL.
 */
export function resolveRpcUrl(chainId: number, rpcUrl: string | undefined): string {
  if (rpcUrl) {
    const known = Object.values(CHAINS).find((c) => strip(c.rpc) === strip(rpcUrl))
    if (known && known.id !== chainId) {
      throw new Error(`RPC_URL is the RPC of chain ${known.id} (${known.name}) but CHAIN_ID=${chainId}. Fix one of them.`)
    }
    return rpcUrl
  }
  const fallback = DEFAULT_RPC_CHAINS.find((c) => c.id === chainId)
  if (fallback) return fallback.rpc
  throw new Error(`RPC_URL is required when CHAIN_ID=${chainId}: default RPCs exist only for chains ${DEFAULT_RPC_CHAINS.map((c) => c.id).join(' and ')}.`)
}

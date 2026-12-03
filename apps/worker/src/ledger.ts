import { BaseError, ContractFunctionRevertedError, createPublicClient, createWalletClient, defineChain, http, parseEventLogs, type Address, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { elysiaLedgerAbi } from '@elysia/contracts-abi'

export interface LedgerConfig {
  rpcUrl: string
  chainId: number
  ledgerAddress: Address
  /** Agent wallet key. Read from env in the worker process only; never logged. */
  agentPrivateKey: Hex
}

export interface RevealInput {
  ledgerId: number
  text: string
  direction: number
  salt: Hex
  /** Candle open prices with 8 decimals. */
  startPrice: bigint
  endPrice: bigint
}

export interface RevealResult {
  txHash: Hex
  won: boolean
  returnBps: bigint
}

/**
 * viem puts the call arguments in its error messages, and the reveal arguments hold the unrevealed text and salt.
 * Only the revert name or the error class may reach the logs.
 */
function safeRevealError(e: unknown): Error {
  const reverted = e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : null
  const reason = reverted instanceof ContractFunctionRevertedError ? (reverted.data?.errorName ?? 'reverted') : e instanceof Error ? e.name : 'unknown error'
  return new Error(`reveal not sent: ${reason}`)
}

export function createLedgerClient(cfg: LedgerConfig) {
  const chain = defineChain({
    id: cfg.chainId,
    name: `chain-${cfg.chainId}`,
    nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 },
    rpcUrls: { default: { http: [cfg.rpcUrl] } },
  })
  const account = privateKeyToAccount(cfg.agentPrivateKey)
  const pub = createPublicClient({ chain, transport: http(cfg.rpcUrl) })
  const wallet = createWalletClient({ account, chain, transport: http(cfg.rpcUrl) })
  const address = cfg.ledgerAddress

  return {
    agentAddress: account.address,

    /** Chain time (seconds, UTC) from the latest block. */
    async chainTime(): Promise<bigint> {
      return (await pub.getBlock()).timestamp
    },

    /** The single asset this ledger scores (WHYPE on Elysium). */
    async asset(): Promise<Address> {
      return pub.readContract({ address, abi: elysiaLedgerAbi, functionName: 'asset' })
    },

    /** Gas balance of the agent wallet, in wei. */
    async agentBalance(): Promise<bigint> {
      return pub.getBalance({ address: account.address })
    },

    /** commit(hash, horizon): waits for a successful receipt; nothing may be posted before that. */
    async commit(hash: Hex, horizon: number): Promise<{ ledgerId: number; txHash: Hex; committedAt: bigint }> {
      const txHash = await wallet.writeContract({ address, abi: elysiaLedgerAbi, functionName: 'commit', args: [hash, horizon] })
      const receipt = await pub.waitForTransactionReceipt({ hash: txHash })
      if (receipt.status !== 'success') throw new Error(`commit failed (tx ${txHash})`)
      const [ev] = parseEventLogs({ abi: elysiaLedgerAbi, logs: receipt.logs, eventName: 'Committed' })
      if (!ev) throw new Error(`Committed event not found (tx ${txHash})`)
      return { ledgerId: Number(ev.args.id), txHash, committedAt: BigInt(ev.args.committedAt) }
    },

    /** Simulated first: a reverted transaction would publish the text and salt without recording the reveal. */
    async reveal(p: RevealInput): Promise<RevealResult> {
      let txHash: Hex
      try {
        const { request } = await pub.simulateContract({
          account,
          address,
          abi: elysiaLedgerAbi,
          functionName: 'reveal',
          args: [BigInt(p.ledgerId), p.text, p.direction, p.salt, p.startPrice, p.endPrice],
        })
        txHash = await wallet.writeContract(request)
      } catch (e) {
        throw safeRevealError(e)
      }
      const receipt = await pub.waitForTransactionReceipt({ hash: txHash })
      if (receipt.status !== 'success') throw new Error(`reveal failed (tx ${txHash})`)
      const [ev] = parseEventLogs({ abi: elysiaLedgerAbi, logs: receipt.logs, eventName: 'Revealed' })
      if (!ev) throw new Error(`Revealed event not found (tx ${txHash})`)
      return { txHash, won: ev.args.won, returnBps: BigInt(ev.args.returnBps) }
    },
  }
}

export type LedgerClient = ReturnType<typeof createLedgerClient>

import { BaseError, ContractFunctionRevertedError, createPublicClient, createWalletClient, defineChain, http, parseEventLogs, type Address, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { elysiaLedgerAbi } from '@elysia/contracts-abi'
import { candleTimes } from '@elysia/shared'

/** Blocks per eth_getLogs request while looking for one of our own events. */
const LOG_CHUNK = 5_000n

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

  const getPrediction = (id: bigint) => pub.readContract({ address, abi: elysiaLedgerAbi, functionName: 'getPrediction', args: [id] })

  /** First block whose timestamp is at least `time` (binary search: no log index needed). */
  async function firstBlockAt(time: bigint): Promise<bigint> {
    let low = 0n
    let high = await pub.getBlockNumber({ cacheTime: 0 })
    while (low < high) {
      const mid = (low + high) / 2n
      if ((await pub.getBlock({ blockNumber: mid })).timestamp < time) low = mid + 1n
      else high = mid
    }
    return low
  }

  /** Transaction of the first matching event at or after `time`. Ours happen close to it, so the first chunk usually hits. */
  async function eventTx(query: { eventName: 'Committed'; args: { hash: Hex } } | { eventName: 'Revealed'; args: { id: bigint } }, time: bigint): Promise<Hex> {
    const head = await pub.getBlockNumber({ cacheTime: 0 }) // a cached head would hide a block mined seconds ago
    for (let from = await firstBlockAt(time); from <= head; from += LOG_CHUNK) {
      const to = from + LOG_CHUNK - 1n < head ? from + LOG_CHUNK - 1n : head
      const [log] = await pub.getContractEvents({ address, abi: elysiaLedgerAbi, ...query, fromBlock: from, toBlock: to })
      if (log) return log.transactionHash
    }
    throw new Error(`${query.eventName} event not found on-chain`)
  }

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

    /**
     * The commit of `hash` if it is already on-chain, else null. Covers a commit that was mined while the worker
     * failed to record it: sending it again would revert, and the prediction would never be revealed.
     */
    async findCommit(hash: Hex): Promise<{ ledgerId: number; txHash: Hex; committedAt: bigint } | null> {
      if (!(await pub.readContract({ address, abi: elysiaLedgerAbi, functionName: 'hashUsed', args: [hash] }))) return null
      for (let id = (await pub.readContract({ address, abi: elysiaLedgerAbi, functionName: 'commitCount' })) - 1n; id >= 0n; id--) {
        const p = await getPrediction(id)
        if (p.hash !== hash) continue
        const committedAt = BigInt(p.committedAt)
        return { ledgerId: Number(id), txHash: await eventTx({ eventName: 'Committed', args: { hash } }, committedAt), committedAt }
      }
      throw new Error('hash is marked as used but no prediction holds it')
    },

    /** The recorded reveal of a prediction, or null while it is unrevealed. */
    async findReveal(ledgerId: number): Promise<(RevealResult & { startPrice: bigint; endPrice: bigint }) | null> {
      const p = await getPrediction(BigInt(ledgerId))
      if (!p.revealed) return null
      const { endAt } = candleTimes(BigInt(p.committedAt), p.horizon)
      return {
        txHash: await eventTx({ eventName: 'Revealed', args: { id: BigInt(ledgerId) } }, endAt),
        won: p.won,
        returnBps: BigInt(p.returnBps),
        startPrice: BigInt(p.startPrice),
        endPrice: BigInt(p.endPrice),
      }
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

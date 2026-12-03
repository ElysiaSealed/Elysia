import { erc20Abi, parseAbiItem, type PublicClient } from 'viem'
import type { ChainData } from './external-token'

/**
 * Holders and creator of a token computed from its Transfer logs, for chains without a usable explorer API.
 * Fail closed: an incomplete history or balances that do not add up to the total supply give no result.
 */

export interface TransferRow {
  from: string
  to: string
  value: bigint
  transactionHash: string
}

export interface ChainReader {
  latestBlock(): Promise<bigint>
  totalSupply(token: string): Promise<bigint>
  /** Transfer logs in chain order. Throws when the RPC refuses the range. */
  transfers(token: string, from: bigint, to: bigint): Promise<TransferRow[]>
  sender(transactionHash: string): Promise<string>
}

/** Limits per token, so one very busy token cannot hold a request or the RPC for long. */
const MAX_LOG_REQUESTS = 80
const MAX_TRANSFERS = 300_000
const DEADLINE_MS = 20_000

const ZERO = '0x0000000000000000000000000000000000000000'
const DEAD = '0x000000000000000000000000000000000000dead'
const RANGE_ERROR = /limit|exceed|too many|too large|range/i

export const NO_CHAIN_DATA: ChainData = { name: null, symbol: null, holderCount: null, top: null, creator: null, verified: null }

/** The whole history, splitting the block range whenever the RPC says it holds too many logs. */
async function allTransfers(reader: ChainReader, token: string, head: bigint): Promise<TransferRow[] | null> {
  const started = Date.now()
  const rows: TransferRow[] = []
  // A stack of ranges with the earliest on top keeps the rows in chain order.
  const ranges: [bigint, bigint][] = [[0n, head]]
  for (let requests = 0; ranges.length > 0; requests++) {
    if (requests >= MAX_LOG_REQUESTS || rows.length > MAX_TRANSFERS || Date.now() - started > DEADLINE_MS) return null
    const [from, to] = ranges.pop()!
    try {
      for (const row of await reader.transfers(token, from, to)) rows.push(row)
    } catch (e) {
      if (from >= to || !RANGE_ERROR.test(e instanceof Error ? e.message : String(e))) return null
      const mid = (from + to) / 2n
      ranges.push([mid + 1n, to], [from, mid])
    }
  }
  return rows
}

export async function readChainData(reader: ChainReader, token: string, excluded: readonly string[]): Promise<ChainData> {
  try {
    const head = await reader.latestBlock()
    const [supply, rows] = await Promise.all([reader.totalSupply(token), allTransfers(reader, token, head)])
    if (!rows || rows.length === 0 || supply <= 0n) return NO_CHAIN_DATA

    const balances = new Map<string, bigint>()
    for (const r of rows) {
      const from = r.from.toLowerCase()
      const to = r.to.toLowerCase()
      balances.set(from, (balances.get(from) ?? 0n) - r.value)
      balances.set(to, (balances.get(to) ?? 0n) + r.value)
    }
    balances.delete(ZERO)
    const held = [...balances].filter(([, v]) => v > 0n)
    // Tokens that change balances without Transfer events would give wrong shares. The head moving by a transfer is the same case.
    if (held.reduce((a, [, v]) => a + v, 0n) !== supply) return NO_CHAIN_DATA

    const skip = new Set([DEAD, ...excluded.map((a) => a.toLowerCase())])
    const holders = held.filter(([a]) => !skip.has(a)).sort((a, b) => (a[1] === b[1] ? 0 : a[1] > b[1] ? -1 : 1))
    const mint = rows.find((r) => r.from.toLowerCase() === ZERO)
    const creator = mint ? await reader.sender(mint.transactionHash).catch(() => null) : null
    return {
      ...NO_CHAIN_DATA,
      holderCount: holders.length,
      top: holders.slice(0, 10).map(([address, v]) => ({ address, shareBps: Number((v * 10_000n) / supply) })),
      creator,
    }
  } catch {
    return NO_CHAIN_DATA
  }
}

const transferEvent = parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 value)')

export function createChainReader(client: PublicClient): ChainReader {
  return {
    latestBlock: () => client.getBlockNumber(),
    totalSupply: (token) => client.readContract({ address: token as `0x${string}`, abi: erc20Abi, functionName: 'totalSupply' }),
    async transfers(token, fromBlock, toBlock) {
      const logs = await client.getLogs({ address: token as `0x${string}`, event: transferEvent, fromBlock, toBlock, strict: true })
      return logs.map((l) => ({ from: l.args.from, to: l.args.to, value: l.args.value, transactionHash: l.transactionHash! }))
    },
    sender: async (hash) => (await client.getTransaction({ hash: hash as `0x${string}` })).from,
  }
}

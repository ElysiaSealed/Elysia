import { describe, expect, it } from 'vitest'
import { readChainData, type ChainReader, type TransferRow } from '../src/chain-data'

const ZERO = '0x0000000000000000000000000000000000000000'
const TOKEN = '0x0f8110b99bc4c5c0b22aa7dcf17a06935f7b8f4a'
const POOL = '0x00000000000000000000000000000000000000AA'
const A = '0x00000000000000000000000000000000000000bb'
const B = '0x00000000000000000000000000000000000000cc'
const CREATOR = '0x00000000000000000000000000000000000000dd'

const row = (from: string, to: string, value: bigint, block: number): TransferRow & { block: bigint } => ({ from, to, value, transactionHash: `0xtx${block}`, block: BigInt(block) })
const history = [row(ZERO, POOL, 1000n, 10), row(POOL, A, 300n, 20), row(POOL, B, 100n, 70), row(A, B, 50n, 90)]

/** Refuses ranges holding more than `max` logs, like the RPC does. */
const reader = (over: Partial<ChainReader> = {}, max = 100, rows = history): ChainReader => ({
  latestBlock: async () => 100n,
  totalSupply: async () => 1000n,
  transfers: async (_t, from, to) => {
    const hit = rows.filter((r) => r.block >= from && r.block <= to)
    if (hit.length > max) throw new Error('logs count limit exceeded')
    return hit
  },
  sender: async (hash) => (hash === '0xtx10' ? CREATOR : A),
  ...over,
})

describe('readChainData', () => {
  it('computes shares without pool contracts and takes the sender of the first mint as creator', async () => {
    const c = await readChainData(reader(), TOKEN, [POOL])
    expect(c.top).toEqual([
      { address: A.toLowerCase(), shareBps: 2500 },
      { address: B.toLowerCase(), shareBps: 1500 },
    ])
    expect(c.holderCount).toBe(2)
    expect(c.creator).toBe(CREATOR)
    expect(c.verified).toBeNull()
  })

  it('splits the block range when the RPC refuses it and keeps the same result', async () => {
    expect(await readChainData(reader({}, 1), TOKEN, [POOL])).toEqual(await readChainData(reader(), TOKEN, [POOL]))
  })

  it('gives nothing when the history is incomplete or does not add up', async () => {
    const empty = { name: null, symbol: null, holderCount: null, top: null, creator: null, verified: null }
    expect(await readChainData(reader({}, 100, history.slice(1)), TOKEN, [])).toEqual(empty)
    expect(await readChainData(reader({ totalSupply: async () => 999n }), TOKEN, [])).toEqual(empty)
    expect(await readChainData(reader({ transfers: async () => { throw new Error('socket hang up') } }), TOKEN, [])).toEqual(empty)
    // One block that still holds too many logs cannot be split further.
    expect(await readChainData(reader({ transfers: async () => { throw new Error('logs count limit exceeded') } }), TOKEN, [])).toEqual(empty)
  })

  it('keeps the shares when the creator transaction cannot be read', async () => {
    const c = await readChainData(reader({ sender: async () => { throw new Error('not found') } }), TOKEN, [POOL])
    expect(c.creator).toBeNull()
    expect(c.top).toHaveLength(2)
  })
})

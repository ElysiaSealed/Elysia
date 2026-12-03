import { describe, expect, it } from 'vitest'
import { CHAINS } from '@elysia/shared'
import { readLaunches, selectLaunches, type PoolLog } from '../src/launches'

const { launchpads, whype, usdc } = CHAINS.elysium
const ZERO = '0x0000000000000000000000000000000000000000'
const quotes = [ZERO, whype, usdc]
const TOKEN = '0x1c922dC90df73FFB470937cdCA159B75632D9298'
const OTHER = '0x00000000000000000000000000000000000000aa'
const [montra, , eleos] = launchpads

const log = (over: Partial<PoolLog['args']> & { address?: string } = {}): PoolLog => ({
  address: over.address ?? montra.poolManager,
  args: { currency0: over.currency0 ?? ZERO, currency1: over.currency1 ?? TOKEN, hooks: over.hooks ?? montra.hook },
  blockNumber: 1n,
  transactionHash: '0x01',
})
const select = (l: PoolLog) => selectLaunches([l], launchpads, quotes)

describe('selectLaunches', () => {
  it('takes the non-quote side as the launched token, in either position', () => {
    expect(select(log()).launches[0]).toMatchObject({ token: TOKEN, quote: ZERO, launchpad: 'montra' })
    expect(select(log({ currency0: TOKEN, currency1: whype })).launches[0]).toMatchObject({ token: TOKEN, quote: whype })
  })

  it('recognises each launchpad by manager and hook', () => {
    expect(select(log({ address: eleos.poolManager, hooks: eleos.hook })).launches[0]?.launchpad).toBe('eleos')
  })

  it('ignores unknown hooks and a known hook on the wrong emitter', () => {
    expect(select(log({ hooks: ZERO })).launches).toEqual([])
    expect(select(log({ address: OTHER })).launches).toEqual([])
    expect(select(log({ address: eleos.poolManager })).launches).toEqual([])
  })

  it('skips and counts a pool whose new token cannot be known', () => {
    expect(select(log({ currency0: OTHER }))).toEqual({ launches: [], skipped: 1 })
    expect(select(log({ currency1: usdc }))).toEqual({ launches: [], skipped: 1 })
  })
})

describe('readLaunches', () => {
  const reader = {
    creatorOf: async () => OTHER,
    readText: async (_t: string, fn: 'name' | 'symbol') => (fn === 'name' ? `A\u0000${'x'.repeat(100)}` : null),
    blockTime: async () => new Date(0),
  }
  const { launches } = select(log())

  it('keeps unknown values null and caps token text', async () => {
    const [row] = await readLaunches(reader, launches)
    expect(row?.name).toHaveLength(64)
    expect(row?.name).not.toContain('\u0000')
    expect(row?.symbol).toBeNull()
    expect(row?.creatorTaxBps).toBeUndefined()
    expect(row?.launchpad).toBe('montra')
  })

  it('fails the whole chunk when the creator cannot be read', async () => {
    await expect(readLaunches({ ...reader, creatorOf: async () => Promise.reject(new Error('rpc')) }, launches)).rejects.toThrow('rpc')
  })
})

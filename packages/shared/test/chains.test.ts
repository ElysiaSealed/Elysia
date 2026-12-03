import { describe, expect, it } from 'vitest'
import { CHAINS, chainSlug } from '../src/chains'

describe('chainSlug', () => {
  it('maps each chain to its slug', () => {
    expect(chainSlug(CHAINS.mainnet.id)).toBe('robinhood')
    expect(chainSlug(99901)).toBe('elysium')
    expect(chainSlug(99801)).toBe('elysium-testnet')
  })

  it('fails closed for an unknown chain ID instead of falling back to another chain', () => {
    expect(() => chainSlug(31337)).toThrow(/Unknown chain ID 31337/)
  })
})

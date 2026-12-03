import { describe, expect, it } from 'vitest'
import { CHAINS } from '@elysia/shared'
import { resolvePaymentNetwork } from '../src/payment-network'

const TUSDG = '0x00000000000000000000000000000000000000ee'

describe('resolvePaymentNetwork', () => {
  it('default mainnet uses the official USDG and mainnet RPC', () => {
    const n = resolvePaymentNetwork({ PAYMENT_CHAIN_ID: 4663 })!
    expect(n.chainId).toBe(4663)
    expect(n.usdg).toBe(CHAINS.mainnet.usdg)
    expect(n.rpcUrl).toBe(CHAINS.mainnet.rpc)
    expect(n.currency).toBe('USDG')
    expect(n.chain).toEqual({ name: 'Robinhood Chain', rpcUrl: CHAINS.mainnet.rpc, explorerUrl: CHAINS.mainnet.explorer, nativeSymbol: CHAINS.mainnet.nativeCurrency.symbol })
  })

  it('legacy ASK_RPC_URL is still used on mainnet', () => {
    expect(resolvePaymentNetwork({ PAYMENT_CHAIN_ID: 4663, ASK_RPC_URL: 'https://rpc.example.test' })!.rpcUrl).toBe('https://rpc.example.test')
  })

  it('mainnet rejects any token other than the official USDG (a test token must not pass)', () => {
    expect(() => resolvePaymentNetwork({ PAYMENT_CHAIN_ID: 4663, PAYMENT_USDG_ADDRESS: TUSDG })).toThrow(/official USDG/)
  })

  it('mainnet accepts the official USDG address regardless of letter case', () => {
    const n = resolvePaymentNetwork({ PAYMENT_CHAIN_ID: 4663, PAYMENT_USDG_ADDRESS: CHAINS.mainnet.usdg.toLowerCase() })!
    expect(n.usdg).toBe(CHAINS.mainnet.usdg)
  })

  it('testnet uses the test token from env and the testnet RPC; the mainnet ASK_RPC_URL is not carried over', () => {
    const n = resolvePaymentNetwork({ PAYMENT_CHAIN_ID: 46630, PAYMENT_USDG_ADDRESS: TUSDG, ASK_RPC_URL: CHAINS.mainnet.rpc })!
    expect(n.chainId).toBe(46630)
    expect(n.usdg).toBe(TUSDG)
    expect(n.rpcUrl).toBe(CHAINS.testnet.rpc)
    expect(n.chain.name).toBe(CHAINS.testnet.name)
  })

  it('testnet without a test token is inactive (503) and never falls back to mainnet USDG', () => {
    expect(resolvePaymentNetwork({ PAYMENT_CHAIN_ID: 46630 })).toBeUndefined()
  })

  it('an unknown chain is rejected', () => {
    expect(() => resolvePaymentNetwork({ PAYMENT_CHAIN_ID: 1 })).toThrow(/not supported/)
  })
})

describe('resolvePaymentNetwork: Elysium', () => {
  it('uses the official USDC and the Elysium RPC, and ignores the Robinhood ASK_RPC_URL', () => {
    const n = resolvePaymentNetwork({ PAYMENT_CHAIN_ID: 99901, ASK_RPC_URL: CHAINS.mainnet.rpc })!
    expect(n).toMatchObject({ chainId: 99901, usdg: CHAINS.elysium.usdc, currency: 'USDC', rpcUrl: CHAINS.elysium.rpc })
    expect(n.chain.nativeSymbol).toBe('HYPE')
  })

  it('rejects any other token, including the Robinhood USDG', () => {
    for (const token of [TUSDG, CHAINS.mainnet.usdg]) {
      expect(() => resolvePaymentNetwork({ PAYMENT_CHAIN_ID: 99901, PAYMENT_USDG_ADDRESS: token })).toThrow(/official USDC/)
    }
  })

  it('the Elysium testnet is not a payment network', () => {
    expect(() => resolvePaymentNetwork({ PAYMENT_CHAIN_ID: 99801, PAYMENT_USDG_ADDRESS: TUSDG })).toThrow(/not supported/)
  })
})

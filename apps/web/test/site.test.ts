import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { LEDGER_ADDRESS } from '../src/lib/site'

describe('site constants', () => {
  it('shows the deployed ElysiaLedger address', () => {
    const file = new URL('../../../packages/contracts-abi/addresses/elysium.json', import.meta.url)
    expect(LEDGER_ADDRESS).toBe(JSON.parse(readFileSync(file, 'utf8')).contracts.ElysiaLedger)
  })
})

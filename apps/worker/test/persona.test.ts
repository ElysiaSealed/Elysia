import { describe, expect, it } from 'vitest'
import { PERSONA_SYSTEM, buildPredictionPrompt } from '../prompts/persona'

const prompt = (bps: number) =>
  buildPredictionPrompt([{ symbol: 'HYPE', asset: `0x${'11'.repeat(20)}`, oraclePrice: '$30.00', change24h: { bps, windowHours: 24 } }], 24)

describe('prediction prompt wording for price changes', () => {
  it('labels the change as a price that rose, fell or stayed flat', () => {
    expect(prompt(-834)).toContain('"price":"fell","percent":"8.34%"')
    expect(prompt(120)).toContain('"price":"rose"')
    expect(prompt(0)).toContain('"price":"was flat"')
  })

  // The first live call named a price fall an "outflow".
  it('forbids fund-flow words for a price change', () => {
    expect(PERSONA_SYSTEM).toContain('say the price "rose" or "fell". Never describe it as inflow, outflow')
    expect(prompt(-834)).not.toMatch(/inflow|outflow/i)
  })
})

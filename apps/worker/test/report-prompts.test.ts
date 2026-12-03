import { describe, expect, it } from 'vitest'
import { REPORT_SYSTEM, buildGraduationPrompt, buildLaunchPrompt, buildPonsPrompt, buildSummaryPrompt } from '../prompts/reports'
import type { TokenFacts } from '../src/facts'

const token = { symbol: 'OAK', graduated: false, creatorTaxBps: null, topHolderShareBps: null, redFlags: [] } as unknown as TokenFacts

describe('report prompts', () => {
  it('name Elysium and no other chain or its launchpad', () => {
    const all = [
      REPORT_SYSTEM,
      buildSummaryPrompt([{ symbol: 'HYPE', price: '$30.00', change: null, whales: null }]),
      buildPonsPrompt({ top: null, graduated: [] }),
      buildGraduationPrompt(token),
      buildLaunchPrompt(token, 1),
    ].join('\n')
    expect(REPORT_SYSTEM).toContain('on Elysium')
    expect(all).not.toMatch(/robinhood|pons/i)
  })
})

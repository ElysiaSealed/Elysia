import { describe, expect, it } from 'vitest'
import { fmtTokens } from '../src/lib/format'

describe('fmtTokens', () => {
  it('groups thousands and cuts to four decimals without rounding up', () => {
    expect(fmtTokens('1234567.891299')).toBe('1,234,567.8912')
    expect(fmtTokens('1000')).toBe('1,000')
    expect(fmtTokens('5.10000')).toBe('5.1')
    expect(fmtTokens('0')).toBe('0')
  })

  it('does not show a dust amount as zero', () => {
    expect(fmtTokens('0.000000000000003826')).toBe('<0.0001')
  })
})

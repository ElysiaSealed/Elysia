import { describe, expect, it } from 'vitest'
import { evaluate } from '../src'

const FACTS = ['142.10', '35 bps', '0.35%', '7']
const run = (text: string, facts: string[] | null = FACTS) =>
  evaluate({ type: 'prediction', text, dataComplete: true, ...(facts ? { facts } : {}) })
const NFA = 'Bukan nasihat keuangan.'

describe('numbers must be traceable to tool results (pipeline rule 3)', () => {
  it('passes: every number is in the facts', () => {
    expect(run(`NVDA 142.10, premium DEX 35 bps (0.35%) di atas oracle. Horizon 7 hari. ${NFA}`).reasons).toEqual([])
  })

  it('blocked: a real LLM hallucination, "35 bps" written as "+3,5%"', () => {
    const d = run(`NVDA 142.10, premium DEX 35 bps (+3,5%) di atas oracle. Horizon 7 hari. ${NFA}`)
    expect(d.allowed).toBe(false)
    expect(d.reasons).toContain('NUMBER_UNTRACED')
  })

  it('blocked: made-up numbers, EN and ID', () => {
    expect(run(`NVDA at 150.25 today, horizon 7 days. ${NFA}`).reasons).toContain('NUMBER_UNTRACED')
    expect(run(`Volume naik 12% dalam 7 hari. ${NFA}`).reasons).toContain('NUMBER_UNTRACED')
  })

  it('a decimal comma and a decimal point are treated the same', () => {
    expect(run(`NVDA 142,10 dan 0,35% dalam 7 hari. ${NFA}`).reasons).toEqual([])
  })

  it('thousands separators are normalised', () => {
    const d = evaluate({ type: 'prediction', text: `Volume 1.234.567 dalam 7 hari. ${NFA}`, dataComplete: true, facts: ['1,234,567', '7'] })
    expect(d.reasons).toEqual([])
  })

  it('numbers inside 0x addresses or hashes are not counted', () => {
    const addr = '0x1111111111111111111111111111111111111111'
    const d = evaluate({
      type: 'prediction',
      text: `Kontrak ${addr}, horizon 7 hari. ${NFA}`,
      dataComplete: true,
      tokens: [{ address: addr, ageSeconds: 7200 }],
      facts: ['7'],
    })
    expect(d.reasons).toEqual([])
  })

  it('no facts: the rule is skipped (compatible with old callers)', () => {
    expect(run(`NVDA 999 dalam 5 hari. ${NFA}`, null).reasons).not.toContain('NUMBER_UNTRACED')
  })

  it('empty facts: text with numbers is blocked', () => {
    expect(run(`NVDA 142.10. ${NFA}`, []).reasons).toContain('NUMBER_UNTRACED')
  })

  it('text without numbers passes', () => {
    expect(run(`NVDA diprediksi ditutup lebih tinggi. ${NFA}`, []).reasons).toEqual([])
  })
})

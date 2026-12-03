import { describe, expect, it } from 'vitest'
import { optionalEncKey, optionalPrivateKey, normalizeEncKey, normalizePrivateKey } from '../src/keys'

const HEX = 'ab'.repeat(32)

describe('key normalisation', () => {
  it('private key: accepts with or without 0x, spaces, quotes, newlines; the result is always 0x + 64 hex', () => {
    for (const v of [HEX, `0x${HEX}`, `0X${HEX}`, ` ${HEX}\n`, `"0x${HEX}"`, `'${HEX}'`]) expect(normalizePrivateKey(v)).toBe(`0x${HEX}`)
  })
  it('encryption key: without 0x', () => {
    expect(normalizeEncKey(` 0x${HEX} `)).toBe(HEX)
    expect(normalizeEncKey(HEX)).toBe(HEX)
  })
  it('schema: empty = not set; a malformed value is rejected without leaking it', () => {
    expect(optionalPrivateKey.parse('')).toBe('')
    expect(optionalPrivateKey.parse(undefined)).toBeUndefined()
    expect(optionalPrivateKey.parse(HEX)).toBe(`0x${HEX}`)
    const secret = 'not-a-real-value'
    const r = optionalPrivateKey.safeParse(secret)
    expect(r.success).toBe(false)
    if (!r.success) expect(JSON.stringify(r.error.issues)).not.toContain(secret)
    expect(optionalEncKey.safeParse('xyz').success).toBe(false)
    expect(optionalEncKey.parse(`0x${HEX}`)).toBe(HEX)
  })
})

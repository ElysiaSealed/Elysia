import { z } from 'zod'

/** Strip spaces, newlines and surrounding quotes (a common mistake when pasting a value into a dashboard). */
export const cleanSecret = (s: string): string => s.trim().replace(/^["']|["']$/g, '').trim()

/** 32-byte EVM private key: accepted with or without 0x; the result is always `0x` + 64 hex. Empty stays empty. */
export const normalizePrivateKey = (s: string): string => {
  const c = cleanSecret(s)
  const hex = c.replace(/^0x/i, '')
  return /^[0-9a-fA-F]{64}$/.test(hex) ? `0x${hex}` : c
}

/** 32-byte encryption key: 64 hex, accepted with or without 0x; the result has no 0x. */
export const normalizeEncKey = (s: string): string => cleanSecret(s).replace(/^0x/i, '')

/**
 * Error messages do NOT contain the value (zod only reports the field name). Empty counts as not set, so an empty
 * variable in the dashboard does not crash the worker.
 */
export const optionalPrivateKey = z
  .string()
  .transform(normalizePrivateKey)
  .pipe(z.union([z.literal(''), z.string().regex(/^0x[0-9a-fA-F]{64}$/, 'must be 64 hex characters (0x allowed)')]))
  .optional()

export const optionalEncKey = z
  .string()
  .transform(normalizeEncKey)
  .pipe(z.union([z.literal(''), z.string().regex(/^[0-9a-fA-F]{64}$/, 'must be 64 hex characters')]))
  .optional()

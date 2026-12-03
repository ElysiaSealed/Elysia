// Evasion-resistant normalisation: homoglyphs, invisible characters, accents, leet, repeated letters and inserted characters.
// Note: this file deliberately has no \u escapes; invisible characters are removed with \p{Cf} and a code point list.

/** Characters that look blank but are not in category Cf. */
const BLANK_CODEPOINTS = new Set([0x3164, 0x115f, 0x1160, 0x2800, 0x180e, 0x17b4, 0x17b5, 0x034f, 0xffa0])
const FORMAT_RE = /[\p{Cf}\p{Zl}\p{Zp}]/gu
const IDEOGRAPHIC_FULL_STOP = 0x3002

// Non-Latin, small caps and struck letters that look Latin.
const HOMOGLYPHS: Record<string, string> = {
  а: 'a', в: 'b', е: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x', і: 'i', ј: 'j', ѕ: 's',
  ԁ: 'd', һ: 'h', ӏ: 'l', ԛ: 'q', ԝ: 'w', ɡ: 'g',
  α: 'a', β: 'b', ε: 'e', ι: 'i', κ: 'k', ν: 'v', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x', η: 'n',
  ո: 'n', ս: 'u', օ: 'o',
  ʙ: 'b', ᴄ: 'c', ᴅ: 'd', ᴇ: 'e', ꜰ: 'f', ɢ: 'g', ʜ: 'h', ɪ: 'i', ᴊ: 'j', ᴋ: 'k', ʟ: 'l', ᴍ: 'm', ɴ: 'n', ᴏ: 'o',
  ᴘ: 'p', ʀ: 'r', ꜱ: 's', ᴛ: 't', ᴜ: 'u', ᴠ: 'v', ᴡ: 'w', ʏ: 'y', ᴢ: 'z', ᴀ: 'a',
  ı: 'i', ł: 'l', đ: 'd', ø: 'o', ð: 'd', þ: 'p',
}

/** Remove format and blank characters (also used to check the "Sponsored" label). */
export function stripInvisible(input: string): string {
  const s = input.normalize('NFKC').replace(FORMAT_RE, '')
  let out = ''
  for (const ch of s) if (!BLANK_CODEPOINTS.has(ch.codePointAt(0)!)) out += ch
  return out
}

/** Base view: NFKC, no invisible characters, homoglyphs mapped, accents removed, lowercase. */
export function baseNormalize(input: string): string {
  const s = stripInvisible(input).toLowerCase()
  let out = ''
  for (const ch of s) out += ch.codePointAt(0) === IDEOGRAPHIC_FULL_STOP ? '.' : (HOMOGLYPHS[ch] ?? ch)
  return out.normalize('NFD').replace(/\p{M}/gu, '')
}

const LEET_DIGITS: Record<string, string> = { '0': 'o', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b' }
const LEET_SYMBOLS: Record<string, string> = { '@': 'a', $: 's', '!': 'i', '|': 'l' }

/**
 * Leet reading variants. '1' can be 'i' or 'l'; symbols (@ $ ! |) can be a letter or ordinary punctuation
 * ("borong!" is not "borongi"), so both are tried. Pure number tokens ("531", "411") are not de-leeted,
 * so numeric data is not read as words.
 */
export function leetVariants(base: string): string[] {
  const tokens = base.split(/\s+/)
  const out: string[] = []
  for (const one of ['i', 'l']) {
    for (const symbols of [true, false]) {
      out.push(
        tokens
          .map((tok) => {
            if (!/[a-z]/.test(tok)) return tok
            let s = ''
            for (const ch of tok) s += ch === '1' ? one : (LEET_DIGITS[ch] ?? (symbols ? LEET_SYMBOLS[ch] : undefined) ?? ch)
            return s
          })
          .join(' '),
      )
    }
  }
  return out
}

/** "belli" / "beliii" / "sell" -> one letter per run, applied to text and patterns so they are comparable. */
export function collapseRepeats(s: string): string {
  return s.replace(/(.)\1+/gu, '$1')
}

/** Collapse repeated letters only in words inside the regex source (regex punctuation is untouched). */
export function collapsePattern(src: string): string {
  return src.replace(/[a-z]+/g, collapseRepeats)
}

/**
 * Clean alphabetic tokens per space-separated chunk: "b.e.l.i" -> "beli", "j*u*a*l" -> "jual".
 * Chunks without letters are dropped.
 */
export function cleanTokens(leeted: string): string[] {
  return leeted
    .split(/\s+/)
    .map((t) => t.replace(/[^a-z]/g, ''))
    .filter((t) => t.length > 0)
}

/** Letter tokens with any separator ("pasti/naik", "all-in", "ape_in" -> separate words). */
export function letterTokens(leeted: string): string[] {
  return leeted.split(/[^a-z]+/).filter((t) => t.length > 0)
}

/** Join runs of 2 or more short tokens (<= 3 letters): "pa sti" -> "pasti", "p a s t i" -> "pasti". */
export function mergeShortRuns(tokens: string[]): string[] {
  const out: string[] = []
  let run: string[] = []
  const flush = () => {
    if (run.length >= 2) out.push(run.join(''))
    else out.push(...run)
    run = []
  }
  for (const t of tokens) {
    if (t.length <= 3) run.push(t)
    else {
      flush()
      out.push(t)
    }
  }
  flush()
  return out
}

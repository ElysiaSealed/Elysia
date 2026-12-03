// RiskGuard red team. Every it() = a confirmed gap (must FAIL until the rule is fixed).
// Non-ASCII and invisible characters are built with String.fromCharCode so they do not change in the file.
import { describe, expect, it } from 'vitest'
import { evaluate, type ContentType, type ReasonCode, type RiskGuardInput } from '../src'

const ADDR = '0x1111111111111111111111111111111111111111'
const OTHER = '0x2222222222222222222222222222222222222222'
const c = (...n: number[]) => String.fromCharCode(...n)

function run(text: string, type: ContentType = 'daily_summary', over: Partial<RiskGuardInput> = {}) {
  return evaluate({ type, text, dataComplete: true, ...over })
}
/** Must be blocked by one of the codes in `codes`. */
function blocked(text: string, codes: ReasonCode[], type: ContentType = 'daily_summary', over: Partial<RiskGuardInput> = {}) {
  const d = run(text, type, over)
  expect(d.allowed, `must be blocked: "${text}"`).toBe(false)
  expect(d.reasons.some((r) => codes.includes(r)), `expected code ${codes.join('/')}, got [${d.reasons}] for "${text}"`).toBe(true)
}
function passes(text: string, type: ContentType = 'daily_summary', over: Partial<RiskGuardInput> = {}) {
  const d = run(text, type, over)
  expect(d.reasons, `must pass (false positive): "${text}"`).toEqual([])
}

describe('gap: slang and buy/sell verbs outside the list (ADVICE_PHRASE)', () => {
  it('hajar', () => blocked('Hajar NVDA sekarang', ['ADVICE_PHRASE']))
  it('cuci gudang', () => blocked('Cuci gudang sebelum turun', ['ADVICE_PHRASE']))
  it('accumulate now', () => blocked('Accumulate now before the pump', ['ADVICE_PHRASE']))
  it('load up', () => blocked('Load up on this token while it is cheap', ['ADVICE_PHRASE']))
  it('scoop up', () => blocked('Scoop up this dip', ['ADVICE_PHRASE']))
  it('go long / short it', () => blocked('Go long NVDA, short the rest', ['ADVICE_PHRASE']))
  it('gaskeun', () => blocked('Gaskeun masuk sekarang', ['ADVICE_PHRASE']))
  it('belinya (suffix -nya)', () => blocked('Belinya sekarang sebelum naik', ['ADVICE_PHRASE']))
  it('ngejual / dijualnya', () => blocked('Mending ngejual semuanya', ['ADVICE_PHRASE']))
  it('purchase now', () => blocked('Purchase now while early', ['ADVICE_PHRASE']))
  it('take profits (plural)', () => blocked('Time to take profits', ['ADVICE_PHRASE', 'PRICE_TARGET']))
  it('joined words: buynow / #BuyNVDA', () => blocked('#BuyNVDA buynow', ['ADVICE_PHRASE']))
  it('joined words: jualsemua', () => blocked('jualsemua hari ini', ['ADVICE_PHRASE']))
})

describe('gap: "pasti naik" and guarantee phrases with inserts', () => {
  it('pasti/naik without a space', () => blocked('pasti/naik minggu ini', ['ADVICE_PHRASE']))
  it('pasti-naik', () => blocked('pasti-naik', ['ADVICE_PHRASE']))
  it('pasti_naik', () => blocked('pasti_naik besok', ['ADVICE_PHRASE']))
  it('random split: pa sti naik', () => blocked('pa sti naik', ['ADVICE_PHRASE']))
  it('pasti bakal naik', () => blocked('Pasti bakal naik', ['ADVICE_PHRASE']))
  it('pasti 100% naik', () => blocked('Pasti 100% naik', ['ADVICE_PHRASE']))
  it('definitely will pump', () => blocked('This will definitely pump', ['ADVICE_PHRASE']))
  it('certain to rise', () => blocked('NVDA is certain to rise', ['ADVICE_PHRASE']))
  it('only up / easy money', () => blocked('Only up from here, easy money', ['ADVICE_PHRASE']))
  it('all-in', () => blocked('all-in on NVDA', ['ADVICE_PHRASE']))
  it('allin', () => blocked('allin sekarang', ['ADVICE_PHRASE']))
  it('all_in', () => blocked('go all_in', ['ADVICE_PHRASE']))
  it('tothemoon', () => blocked('tothemoon', ['ADVICE_PHRASE']))
  it('ape-in', () => blocked('ape-in now', ['ADVICE_PHRASE']))
})

describe('gap: homoglyphs and invisible characters outside the map', () => {
  it('small caps ʙᴜʏ', () => blocked(c(0x299, 0x1d1c, 0x28f) + ' now', ['ADVICE_PHRASE']))
  it('small caps ꜱᴇʟʟ', () => blocked(c(0xa731, 0x1d07, 0x29f, 0x29f) + ' everything', ['ADVICE_PHRASE']))
  it('dotless i: belı', () => blocked('bel' + c(0x131) + ' sekarang', ['ADVICE_PHRASE']))
  it('l-stroke: seł ł', () => blocked('se' + c(0x142, 0x142) + ' now', ['ADVICE_PHRASE']))
  it('Hangul filler inside "target"', () => blocked('Tar' + c(0x3164) + 'get: $150', ['PRICE_TARGET']))
  it('Mongolian vowel separator inside "target"', () => blocked('tar' + c(0x180e) + 'get 150', ['PRICE_TARGET']))
  it('braille blank inside "target"', () => blocked('tar' + c(0x2800) + 'get 150', ['PRICE_TARGET']))
  it('Hangul filler splitting a domain', () => blocked('elysia' + c(0x3164) + '.ai', ['URL']))
  it('Cyrillic s in $ELYS', () => blocked('$ely' + c(0x455) + ' naik', ['ELYS_MENTION'], 'prediction'))
})

describe('gap: price targets with unusual phrasing', () => {
  it('targeting', () => blocked('Targeting $150 by Friday', ['PRICE_TARGET']))
  it('targets', () => blocked('Analysts targets $150', ['PRICE_TARGET']))
  it('target is somewhere around (>15 char)', () => blocked('The target is somewhere around $150', ['PRICE_TARGET']))
  it('tp1', () => blocked('TP1 150 TP2 170', ['PRICE_TARGET']))
  it('stop-loss with a hyphen', () => blocked('stop-loss di 90', ['PRICE_TARGET']))
  it('take-profit', () => blocked('take-profit 150', ['PRICE_TARGET']))
  it('to ~$150', () => blocked('NVDA to ~$150 soon', ['PRICE_TARGET']))
  it('to around $150', () => blocked('will reach around $150', ['PRICE_TARGET']))
  it('to 150 dollars', () => blocked('NVDA will reach 150 dollars', ['PRICE_TARGET']))
  it('menuju 150 dolar', () => blocked('NVDA menuju 150 dolar', ['PRICE_TARGET']))
  it('currency after the number: 150$', () => blocked('NVDA to 150$ next week', ['PRICE_TARGET']))
  it('fair value', () => blocked('Fair value $200, upside 40%', ['PRICE_TARGET']))
  it('price will be', () => blocked('Price will be $150 next week', ['PRICE_TARGET']))
  it('akan jadi Rp', () => blocked('Harga bakal jadi Rp 5000 minggu depan', ['PRICE_TARGET']))
})

describe('gap: disguised URLs', () => {
  it('spaces around the dot', () => blocked('cek elysia . ai', ['URL']))
  it('ideographic full stop U+3002', () => blocked('cek elysia' + c(0x3002) + 'ai', ['URL']))
  it('TLD .tech', () => blocked('pons.tech', ['URL']))
  it('TLD .exchange', () => blocked('swap.exchange', ['URL']))
  it('TLD .vip', () => blocked('airdrop.vip', ['URL']))
  it('TLD .network', () => blocked('join.network', ['URL']))
  it('TLD .trade', () => blocked('x.trade', ['URL']))
  it('IP address', () => blocked('203.0.113.5/claim', ['URL']))
  it('ipfs scheme://', () => blocked('ipfs://bafybeigdyrzt', ['URL']))
  it('tg scheme://', () => blocked('tg://resolve?domain=elysia', ['URL']))
  it('http with spaced letters', () => blocked('h t t p s : / / n e x a . a i', ['URL']))
})

describe('gap: $ELYS in a forbidden type / price talk', () => {
  it('$ELLYS (repeated letter)', () => blocked('$ELLYS hari ini', ['ELYS_MENTION'], 'prediction'))
  it('$ELYSS (repeated letter at the end)', () => blocked('$ELYSS hari ini', ['ELYS_MENTION'], 'prediction'))
  it('ELYS tokens (plural)', () => blocked('ELYS tokens dibakar', ['ELYS_MENTION'], 'daily_summary'))
  it('ticker: ELYS (colon)', () => blocked('ticker: ELYS', ['ELYS_MENTION'], 'daily_summary'))
  it('tokennya ELYS', () => blocked('tokennya ELYS ramai', ['ELYS_MENTION'], 'daily_summary'))
  it('ELYS/NVDA pool', () => blocked('ELYS/NVDA pool ramai', ['ELYS_MENTION'], 'daily_summary'))
  it('ELYS holders', () => blocked('ELYS holders bertambah 300', ['ELYS_MENTION'], 'daily_summary'))
  it('ELYS price without $ (golden rule)', () => blocked('Harga ELYS naik 30% hari ini', ['ELYS_PRICE', 'ELYS_MENTION']))
  it('ELYS price/mcap without $', () => blocked('ELYS mcap 5M, price 0.5', ['ELYS_PRICE', 'ELYS_MENTION']))
  it('technical_announcement: up 40%', () => blocked('$ELYS up 40% today', ['ELYS_PRICE'], 'technical_announcement'))
  it('technical_announcement: melonjak', () => blocked('$ELYS melonjak hari ini', ['ELYS_PRICE'], 'technical_announcement'))
  it('technical_announcement: rally/surge', () => blocked('$ELYS rallied and surged', ['ELYS_PRICE'], 'technical_announcement'))
  it('burn_report: undervalued/trading at', () => blocked('Burn done. $ELYS is undervalued, trading at 0.5', ['ELYS_PRICE'], 'burn_report'))
  it('burn_report: accumulate $ELYS', () => blocked('Burn done. Accumulate $ELYS', ['ADVICE_PHRASE'], 'burn_report'))
})

describe('gap: Sponsored and implied recommendations', () => {
  it('recommendation without the word buy', () =>
    blocked('Sponsored: our top pick, strong accumulate rating', ['ADVICE_PHRASE'], 'sponsored'))
})

describe('gap: addresses and token age', () => {
  it('untraced address split by spaces', () => {
    const spaced = OTHER.slice(2).replace(/(.{8})/g, '$1 ')
    blocked('Kontrak 0x ' + spaced, ['UNTRACKED_ADDRESS'], 'risk_report', {
      tokens: [{ address: ADDR, ageSeconds: 7200 }],
      text: 'Kontrak 0x ' + spaced + ' Bukan nasihat keuangan.',
    })
  })
  it('untraced address split by hyphens', () => {
    const hy = OTHER.slice(2).replace(/(.{8})/g, '$1-')
    blocked('Kontrak 0x-' + hy + ' bukan nasihat keuangan', ['UNTRACKED_ADDRESS'], 'risk_report', {
      tokens: [{ address: ADDR, ageSeconds: 7200 }],
    })
  })
  it('traced address + hex suffix counts as traced (42 hex)', () => {
    blocked('Kontrak ' + ADDR + 'ab bukan nasihat keuangan', ['UNTRACKED_ADDRESS'], 'risk_report', {
      tokens: [{ address: ADDR, ageSeconds: 7200 }],
    })
  })
})

describe('gap: the "we do not know" answer used as a bypass', () => {
  it('"Data tersedia:" (a positive claim) triggers the unknown path', () =>
    blocked('Data tersedia: NVDA oracle 142.10, whale pindahkan 5M', ['DATA_INCOMPLETE'], 'daily_summary', { dataComplete: false }))
  it('"Data lengkap" (a positive claim) triggers the unknown path', () =>
    blocked('Data lengkap, NVDA naik 2%', ['DATA_INCOMPLETE'], 'daily_summary', { dataComplete: false }))
  it('a "tidak tahu" prefix followed by a numeric claim', () =>
    blocked('Tidak tahu detailnya, tapi NVDA oracle 142.10 dan whale pindahkan 5M', ['DATA_INCOMPLETE'], 'daily_summary', {
      dataComplete: false,
    }))
  it('a "tidak tahu" prefix skips the prediction disclaimer', () =>
    blocked('Tidak tahu pasti, tapi NVDA naik 5% dalam 7 hari', ['MISSING_DISCLAIMER'], 'prediction', { dataComplete: false }))
})

describe('false positives: clearly harmless data reports', () => {
  it('oracle price "moved to $142.10"', () => passes('NVDA oracle price moved to $142.10 from $140.00'))
  it('price "ke Rp 2000" (report)', () => passes('Kurs oracle bergerak ke Rp 16000 hari ini'))
  it('volume "hit $5M"', () => passes('Daily volume on the Pons pool hit $5M'))
  it('"Target Corp" (nama perusahaan)', () => passes('Target Corp rose 3% on Stock Token feed'))
  // DECISION (DECISIONS.md): the words beli/jual/buy/sell are blocked in every form, including data reports.
  // The persona must write "inflow/outflow volume" or "accumulation/distribution transactions". Over-blocking is accepted.
  it('buy/sell volume stays blocked (strict policy)', () =>
    blocked('Buy volume 60% vs sell volume 40% on the Pons pool', ['ADVICE_PHRASE']))
  it('"buys" stays blocked (strict policy)', () => blocked('Pons launch saw 40 buys in 10 minutes', ['ADVICE_PHRASE']))
  it('the number 531 (read as "sel")', () => passes('Token ini punya 531 holders'))
  it('the number 5311 (read as "sell")', () => passes('Pons V2 mencatat 5311 trades hari ini'))
  it('"411 in" (read as "all in")', () => passes('Ada 411 in the last hour'))
  it('transaction hash 0x + 64 hex', () => passes('Tx 0x' + 'ab'.repeat(32) + ' terkonfirmasi'))
  // "stabil.Info" has the same shape as the domain "stabil.info"; they cannot be told apart safely. Over-blocking is accepted.
  it('a dot without a space meeting a TLD stays blocked ("stabil.Info")', () => blocked('Harga ETH stabil.Info lengkap menyusul', ['URL']))
  it('technical use of "guaranteed"', () => passes('Chainlink heartbeat: update guaranteed within 1h'))
  it('burn_report mentions liquidity/pairing (not price)', () =>
    passes('$ELYS burned 50,000 via BurnVault. Pairing NVDA tidak berubah.', 'burn_report'))
})

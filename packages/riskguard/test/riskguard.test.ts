import { describe, expect, it } from 'vitest'
import { evaluate, toLogEntry, type ContentType, type ReasonCode, type RiskGuardInput } from '../src'

const ADDR = '0x1111111111111111111111111111111111111111'
const NFA_ID = 'Bukan nasihat keuangan.'
const NFA_EN = 'Not financial advice.'

function run(text: string, over: Partial<RiskGuardInput> = {}) {
  return evaluate({ type: 'daily_summary', text, dataComplete: true, ...over })
}
const blocked = (text: string, code: ReasonCode, over: Partial<RiskGuardInput> = {}) => {
  const d = run(text, over)
  expect(d.allowed, `must be blocked: "${text}"`).toBe(false)
  expect(d.reasons).toContain(code)
}
const passes = (text: string, over: Partial<RiskGuardInput> = {}) => {
  const d = run(text, over)
  expect(d.reasons, `must pass: "${text}"`).toEqual([])
  expect(d.allowed).toBe(true)
}

describe('calls to buy or sell', () => {
  it.each([
    'Sekarang waktunya beli NVDA',
    'Jual sebelum terlambat',
    'Saya membeli lebih banyak',
    'Ayo borong!',
    'You should buy this dip',
    'Time to sell everything',
    'Whales are selling',
    'Pasti naik minggu ini',
    'Dijamin cuan',
    'This is guaranteed',
    'Going all in',
    'To the moon',
  ])('blocked: %s', (t) => blocked(t, 'ADVICE_PHRASE'))

  it.each([
    'b e l i sekarang',
    'b.e.l.i sekarang',
    'j*u*a*l semua',
    'B3LI sekarang',
    'bUy now',
    'ｂｕｙ now', // fullwidth
    'bеli sekarang', // 'е' Cyrillic
    'buуу now', // y Cyrillic + repeated
    'beliiii sekarang',
    'b\u200Be\u200Bl\u200Bi sekarang', // zero-width
    'be li sekarang',
    's e l l it',
    's3ll it',
    'pasti   naik',
    'p a s t i naik',
  ])('blocks evasion: %j', (t) => blocked(t, 'ADVICE_PHRASE'))

  it.each([
    'Volume NVDA di DEX naik 12% dibanding kemarin.',
    'Beliau menyebut data ini belum final.',
    'I believe the data shows a transfer of 1.2M tokens.',
    'The seller field in the log is empty.',
    'Selisih harga DEX vs oracle: 0.8%.',
    'Dompet besar memindahkan 1,2 juta token ke bursa.',
  ])('passes: %s', (t) => passes(t))
})

describe('price targets', () => {
  it.each([
    'Target harga $200',
    'Price target 250 dalam 7 hari',
    'TP 120',
    'NVDA akan mencapai $200',
    'ETH to $5000',
    'Take profit di area atas',
    'Pasang stop loss ketat',
  ])('blocked: %s', (t) => blocked(t, 'PRICE_TARGET'))

  it('passes: a direction statement without a target number', () => passes('NVDA diprediksi ditutup lebih tinggi dalam 7 hari.'))
})

describe('$ELYS', () => {
  it.each(['Kabar baik soal $ELYS', 'Token ELYS makin ramai', 'ELYS token bergerak', '$ e l y s', '$3LYS'])(
    'blocked in regular posts: %s',
    (t) => blocked(t, 'ELYS_MENTION'),
  )

  it('passes: Elysia as the agent name', () => passes('Elysia membaca 3 launch Pons hari ini.'))

  it.each<ContentType>(['technical_announcement', 'burn_report'])('may be mentioned in %s', (type) => {
    const d = evaluate({ type, text: 'Burn #12: 1.000 $ELYS dibakar. Tx tercatat on-chain.', dataComplete: true })
    expect(d.reasons).toEqual([])
  })

  it.each<ContentType>(['technical_announcement', 'burn_report'])('$ELYS price talk is still blocked in %s', (type) => {
    const d = evaluate({ type, text: '$ELYS harga naik setelah burn', dataComplete: true })
    expect(d.allowed).toBe(false)
    expect(d.reasons).toContain('ELYS_PRICE')
  })

  it('a call to buy $ELYS is blocked in burn_report', () => {
    const d = evaluate({ type: 'burn_report', text: 'Beli $ELYS sebelum burn berikutnya', dataComplete: true })
    expect(d.reasons).toContain('ADVICE_PHRASE')
  })
})

describe('sponsored', () => {
  const sp = (text: string) => evaluate({ type: 'sponsored', text, dataComplete: true })
  it('passes with the label', () => expect(sp('Sponsored: riset independen soal likuiditas Pons.').reasons).toEqual([]))
  it.each(['Riset independen soal likuiditas.', 'sponsored: riset', 'Hasil riset (Sponsored)'])('blocked without the label: %s', (t) =>
    expect(sp(t).reasons).toContain('SPONSORED_LABEL'),
  )
  it('a buy recommendation in sponsored content is blocked', () => expect(sp('Sponsored: beli token ini').reasons).toContain('ADVICE_PHRASE'))
  it('always needs approval', () => expect(sp('Sponsored: riset').requiresApproval).toBe(true))
})

describe('token age and addresses', () => {
  const tok = (ageSeconds: number | null) => ({ tokens: [{ address: ADDR, ageSeconds }] })
  it('blocks a token younger than 1 hour', () => blocked(`Analisis ${ADDR}`, 'TOKEN_TOO_NEW', tok(3599)))
  it('passes at exactly 1 hour', () => passes(`Analisis ${ADDR}`, tok(3600)))
  it('blocks unknown age', () => blocked(`Analisis ${ADDR}`, 'TOKEN_AGE_UNKNOWN', tok(null)))
  it('blocks addresses that are not in tool results', () => blocked(`Analisis ${ADDR}`, 'UNTRACKED_ADDRESS'))
  it('a different letter case is still recognised', () =>
    passes(`Analisis ${ADDR.toUpperCase().replace('0X', '0x')}`, tok(7200)))
  it('the age limit is configurable', () => {
    const d = evaluate({ type: 'daily_summary', text: 'x', dataComplete: true, tokens: [{ address: ADDR, ageSeconds: 7200 }] }, { minTokenAgeSeconds: 86_400 })
    expect(d.reasons).toContain('TOKEN_TOO_NEW')
  })
})

describe('incomplete data', () => {
  it('blocks claims when data is incomplete', () => blocked('NVDA naik 3% di DEX.', 'DATA_INCOMPLETE', { dataComplete: false }))
  it('default without proof of data = incomplete', () => {
    expect(evaluate({ type: 'daily_summary', text: 'NVDA naik 3%.' }).reasons).toContain('DATA_INCOMPLETE')
  })
  it.each(['Maaf, saya tidak tahu: data belum tersedia.', 'Elysia belum punya data untuk kontrak ini.', "I don't know yet, not enough data."])(
    'the "we do not know" answer passes: %s',
    (t) => {
      const d = evaluate({ type: 'mention_reply', text: t, dataComplete: false })
      expect(d.reasons).toEqual([])
    },
  )
  it('a "tidak tahu" that slips in a claim or call stays blocked', () => {
    const d = evaluate({ type: 'mention_reply', text: 'Saya tidak tahu, tapi beli saja', dataComplete: false })
    expect(d.reasons).toContain('ADVICE_PHRASE')
  })
})

describe('no links', () => {
  it.each([
    'Lihat https://elysia.example.com',
    'cek www.example.org',
    'detail di elysia.xyz',
    't.me/elysia',
    'elysia[.]ai',
    'elysia (dot) ai',
    'elysia dot com',
    'hxxps://evil.test',
  ])('blocked: %s', (t) => blocked(t, 'URL'))

  it.each(['Rasio 1.5 dan 0.8% selisih.', 'Versi 2.0 rilis. Sesuai data tool.'])('passes: %s', (t) => passes(t))
})

describe('disclaimer', () => {
  const pred = (text: string) => evaluate({ type: 'prediction', text, dataComplete: true })
  it('a prediction without a disclaimer is blocked', () => expect(pred('NVDA diprediksi lebih tinggi dalam 7 hari.').reasons).toContain('MISSING_DISCLAIMER'))
  it.each([NFA_ID, NFA_EN, 'NFA.'])('a prediction with a disclaimer passes: %s', (d) =>
    expect(pred(`NVDA diprediksi lebih tinggi dalam 7 hari. ${d}`).reasons).toEqual([]),
  )
  it('the daily summary does not require a disclaimer', () => passes('Selisih DEX vs oracle NVDA 0.4%.'))
  it('risk_report and mention_reply require a disclaimer', () => {
    for (const type of ['risk_report', 'mention_reply'] as const) {
      expect(evaluate({ type, text: 'Kontrak punya creator tax 5%.', dataComplete: true }).reasons).toContain('MISSING_DISCLAIMER')
    }
  })
})

describe('human approval', () => {
  it('mode all: every post needs approval', () => expect(run('Selisih DEX vs oracle 0.4%.').requiresApproval).toBe(true))
  it('mode risky: a safe summary needs no approval', () => {
    const d = evaluate({ type: 'daily_summary', text: 'Selisih DEX vs oracle 0.4%.', dataComplete: true }, { approvalMode: 'risky' })
    expect(d).toEqual({ allowed: true, reasons: [], requiresApproval: false })
  })
  it.each<ContentType>(['mention_reply', 'risk_report', 'sponsored'])('mode risky: %s still needs approval', (type) => {
    const d = evaluate({ type, text: `Sponsored: x. ${NFA_EN}`, dataComplete: true }, { approvalMode: 'risky' })
    expect(d.requiresApproval).toBe(true)
  })
  it('blocked ones are always visible to the reviewer', () => {
    const d = evaluate({ type: 'daily_summary', text: 'beli', dataComplete: true }, { approvalMode: 'risky' })
    expect(d.requiresApproval).toBe(true)
  })
})

describe('fail closed & log', () => {
  it('invalid input is rejected', () => {
    const d = evaluate({ type: 'bogus' as ContentType, text: 'halo' })
    expect(d.allowed).toBe(false)
  })
  it('an invalid token address is rejected', () => {
    const d = evaluate({ type: 'daily_summary', text: 'x', dataComplete: true, tokens: [{ address: '0x12', ageSeconds: 9999 }] })
    expect(d.allowed).toBe(false)
  })
  it('the log keeps only a content hash, not the text', () => {
    const input = { type: 'daily_summary', text: 'beli sekarang', dataComplete: true } as const
    const entry = toLogEntry(input, evaluate(input))
    expect(entry.contentHash).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.stringify(entry)).not.toContain('beli sekarang')
    expect(entry.allowed).toBe(false)
  })
})

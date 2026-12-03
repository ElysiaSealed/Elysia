import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { DEFAULT_LLM_PRICING, MockLlm, OpenAiCompatibleLlm, costMicros, generateStructured, pricingFromEnv } from '../src/llm'

describe('LLM pricing', () => {
  it('costMicros: 1 million input + 1 million output tokens = the sum of the per-million prices', () => {
    expect(costMicros(DEFAULT_LLM_PRICING.large, 1_000_000, 1_000_000)).toBe(750_000n + 3_750_000n)
    expect(costMicros(DEFAULT_LLM_PRICING.small, 1_000, 500)).toBe(300n + 1_250n)
  })

  it('pricingFromEnv: Gemini default, per-field override', () => {
    expect(pricingFromEnv({})).toEqual(DEFAULT_LLM_PRICING)
    const p = pricingFromEnv({ LLM_PRICE_LARGE_OUT_USD_MICROS: '1000000', LLM_PRICE_SMALL_IN_USD_MICROS: '' })
    expect(p.large.outPerMTokUsdMicros).toBe(1_000_000n)
    expect(p.large.inPerMTokUsdMicros).toBe(750_000n)
    expect(p.small).toEqual(DEFAULT_LLM_PRICING.small)
  })

  it('generateStructured removes em dashes, raw or escaped', async () => {
    const llm = new MockLlm(() => '{"a":"up — slightly","b":"thin\\u2014weigh it"}')
    const { value } = await generateStructured(llm, z.object({ a: z.string(), b: z.string() }), { tier: 'small', system: '', user: '' })
    expect(value).toEqual({ a: 'up, slightly', b: 'thin, weigh it' })
  })

  it('the adapter uses the price of the model tier in use', async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 2_000_000, completion_tokens: 1_000_000 } }))) as typeof fetch
    const llm = new OpenAiCompatibleLlm({ baseUrl: 'https://x.test/v1', apiKey: 'k', modelSmall: 's', modelLarge: 'l', pricing: DEFAULT_LLM_PRICING, fetchImpl })
    expect((await llm.chat({ tier: 'small', system: '', user: '' })).usage.usdMicros).toBe(2n * 300_000n + 2_500_000n)
    expect((await llm.chat({ tier: 'large', system: '', user: '' })).usage.usdMicros).toBe(2n * 750_000n + 3_750_000n)
  })
})

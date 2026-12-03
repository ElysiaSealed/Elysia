import { z } from 'zod'

export type ModelTier = 'small' | 'large'

export interface Usage {
  model: string
  tokensIn: number
  tokensOut: number
  /** 1e-6 USD */
  usdMicros: bigint
}

export interface ChatRequest {
  tier: ModelTier
  system: string
  user: string
  json?: boolean
}

export interface ChatResponse {
  text: string
  usage: Usage
}

/** LLM provider adapter. The provider is swapped through env without changing callers. */
export interface LlmClient {
  chat(req: ChatRequest): Promise<ChatResponse>
}

export interface LlmPricing {
  /** USD micro per 1 million tokens */
  inPerMTokUsdMicros: bigint
  outPerMTokUsdMicros: bigint
}

/** Default models (Google Gemini through its OpenAI-compatible endpoint, LLM_BASE_URL). Override with LLM_MODEL_*. */
export const DEFAULT_LLM_MODELS: Record<ModelTier, string> = { small: 'gemini-3.5-flash-lite', large: 'gemini-3.8-flash' }

/**
 * Default prices of those models (USD per 1 million tokens, in USD micro), used only for the recorded cost. Not read from the
 * provider: override with the LLM_PRICE_* env variables when the price changes.
 */
export const DEFAULT_LLM_PRICING: Record<ModelTier, LlmPricing> = {
  small: { inPerMTokUsdMicros: 300_000n, outPerMTokUsdMicros: 2_500_000n }, // $0.30 / $2.50
  large: { inPerMTokUsdMicros: 750_000n, outPerMTokUsdMicros: 3_750_000n }, // $0.75 / $3.75
}

const priceEnv = z.coerce.bigint().nonnegative().optional()

/** Price per tier from env (USD micro per 1 million tokens); anything unset uses DEFAULT_LLM_PRICING. */
export function pricingFromEnv(env: Record<string, string | undefined>): Record<ModelTier, LlmPricing> {
  const pick = (name: string, fallback: bigint) => priceEnv.parse(env[name] || undefined) ?? fallback
  const d = DEFAULT_LLM_PRICING
  return {
    small: {
      inPerMTokUsdMicros: pick('LLM_PRICE_SMALL_IN_USD_MICROS', d.small.inPerMTokUsdMicros),
      outPerMTokUsdMicros: pick('LLM_PRICE_SMALL_OUT_USD_MICROS', d.small.outPerMTokUsdMicros),
    },
    large: {
      inPerMTokUsdMicros: pick('LLM_PRICE_LARGE_IN_USD_MICROS', d.large.inPerMTokUsdMicros),
      outPerMTokUsdMicros: pick('LLM_PRICE_LARGE_OUT_USD_MICROS', d.large.outPerMTokUsdMicros),
    },
  }
}

export function costMicros(pricing: LlmPricing, tokensIn: number, tokensOut: number): bigint {
  return (BigInt(tokensIn) * pricing.inPerMTokUsdMicros + BigInt(tokensOut) * pricing.outPerMTokUsdMicros) / 1_000_000n
}

export interface OpenAiCompatibleConfig {
  baseUrl: string
  apiKey: string
  modelSmall: string
  modelLarge: string
  /** Price per tier. Without it the recorded cost is 0 (token counts are still correct). */
  pricing?: Record<ModelTier, LlmPricing>
  fetchImpl?: typeof fetch
}

const completionSchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string().nullable() }) })).min(1),
  usage: z.object({ prompt_tokens: z.number(), completion_tokens: z.number() }).optional(),
})

/** OpenAI-compatible API (base URL from env LLM_BASE_URL). The API key is never logged. */
export class OpenAiCompatibleLlm implements LlmClient {
  constructor(private readonly cfg: OpenAiCompatibleConfig) {}

  async chat(req: ChatRequest): Promise<ChatResponse> {
    const model = req.tier === 'small' ? this.cfg.modelSmall : this.cfg.modelLarge
    const f = this.cfg.fetchImpl ?? fetch
    const res = await f(`${this.cfg.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.cfg.apiKey}` },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: req.system },
          { role: 'user', content: req.user },
        ],
        ...(req.json ? { response_format: { type: 'json_object' } } : {}),
      }),
    })
    if (!res.ok) throw new Error(`LLM HTTP ${res.status}`)
    const body = completionSchema.parse(await res.json())
    const tokensIn = body.usage?.prompt_tokens ?? 0
    const tokensOut = body.usage?.completion_tokens ?? 0
    const pricing = this.cfg.pricing?.[req.tier] ?? { inPerMTokUsdMicros: 0n, outPerMTokUsdMicros: 0n }
    return {
      text: body.choices[0]!.message.content ?? '',
      usage: { model, tokensIn, tokensOut, usdMicros: costMicros(pricing, tokensIn, tokensOut) },
    }
  }
}

/** Mock LLM for tests and while LLM_API_KEY is empty. */
export class MockLlm implements LlmClient {
  readonly calls: ChatRequest[] = []
  constructor(private readonly handler: (req: ChatRequest, callIndex: number) => string) {}

  async chat(req: ChatRequest): Promise<ChatResponse> {
    const text = this.handler(req, this.calls.length)
    this.calls.push(req)
    return { text, usage: { model: `mock-${req.tier}`, tokensIn: 0, tokensOut: 0, usdMicros: 0n } }
  }
}

/** LLM client from env (used by the CLI). Null when LLM_API_KEY or LLM_BASE_URL is empty: nothing is created without a real LLM. */
export function llmFromEnv(env: Record<string, string | undefined>): OpenAiCompatibleLlm | null {
  if (!env.LLM_API_KEY || !env.LLM_BASE_URL) return null
  return new OpenAiCompatibleLlm({
    baseUrl: env.LLM_BASE_URL,
    apiKey: env.LLM_API_KEY,
    modelSmall: env.LLM_MODEL_SMALL ?? DEFAULT_LLM_MODELS.small,
    modelLarge: env.LLM_MODEL_LARGE ?? DEFAULT_LLM_MODELS.large,
    pricing: pricingFromEnv(env),
  })
}

export class LlmOutputError extends Error {}

/** Public copy carries no em dashes. Replaced here, before RiskGuard and the commit hash see the text. */
const EM_DASH = /\s*(?:—|\\u2014)\s*/g

function stripFence(text: string): string {
  return text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
}

/**
 * JSON mode is used rather than a native json_schema: the output is validated with zod and retried when it fails.
 */
export async function generateStructured<T>(
  llm: LlmClient,
  schema: z.ZodType<T>,
  req: Omit<ChatRequest, 'json'>,
  maxRetries = 2,
): Promise<{ value: T; usages: Usage[] }> {
  const usages: Usage[] = []
  let lastError = ''
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const user = attempt === 0 ? req.user : `${req.user}\n\nThe previous answer was invalid (${lastError}). Reply with ONLY valid JSON matching the schema.`
    const res = await llm.chat({ ...req, user, json: true })
    usages.push(res.usage)
    try {
      return { value: schema.parse(JSON.parse(stripFence(res.text).replace(EM_DASH, ', '))), usages }
    } catch (e) {
      lastError = (e instanceof Error ? e.message : 'invalid').slice(0, 200)
    }
  }
  throw new LlmOutputError(`invalid LLM output after ${maxRetries + 1} attempts: ${lastError}`)
}

import { z } from 'zod'
import signalsWhalesFixture from '../../../docs/api/fixtures/signals-whales.json'
import alertFixture from '../../../docs/api/fixtures/alert.json'
import proPlanFixture from '../../../docs/api/fixtures/pro-plan.json'
import proSubscribeFixture from '../../../docs/api/fixtures/pro-subscribe.json'
import telegramLinkFixture from '../../../docs/api/fixtures/telegram-link.json'
import askPlanFixture from '../../../docs/api/fixtures/ask-plan.json'
import askFixture from '../../../docs/api/fixtures/ask.json'
import burnFixture from '../../../docs/api/fixtures/burn.json'
import pricingFixture from '../../../docs/api/fixtures/pricing.json'
import meFixture from '../../../docs/api/fixtures/me.json'
import nonceFixture from '../../../docs/api/fixtures/nonce.json'
import sessionFixture from '../../../docs/api/fixtures/session.json'
import leaderboardFixture from '../../../docs/api/fixtures/leaderboard.json'
import predictionFixture from '../../../docs/api/fixtures/prediction.json'
import proofFixture from '../../../docs/api/fixtures/proof.json'
import proofPopulatedFixture from '../../../docs/api/fixtures/proof.populated.json'
import rugRadarFixture from '../../../docs/api/fixtures/rug-radar.json'
import marketFixture from '../../../docs/api/fixtures/market.json'
import signalsFixture from '../../../docs/api/fixtures/signals.json'
import {
  signalsWhalesResponseSchema,
  type SignalsWhalesResponse,
  alertEventSchema,
  proPlanResponseSchema,
  proSubscribeResponseSchema,
  telegramLinkResponseSchema,
  type AlertEvent,
  type ProPlanResponse,
  type ProSubscribeResponse,
  type TelegramLinkResponse,
  askResponseSchema,
  askPlanResponseSchema,
  type AskPlanResponse,
  burnResponseSchema,
  pricingResponseSchema,
  type PricingResponse,
  meResponseSchema,
  nonceResponseSchema,
  sessionResponseSchema,
  leaderboardResponseSchema,
  predictionResponseSchema,
  proofResponseSchema,
  rugRadarResponseSchema,
  marketResponseSchema,
  signalsResponseSchema,
  type AskRequest,
  type ProSubscribeRequest,
  type MeResponse,
  type NonceResponse,
  type SessionResponse,
  type VerifyRequest,
  type AskResponse,
  type BurnResponse,
  type LeaderboardResponse,
  type PredictionResponse,
  type ProofResponse,
  type RugRadarResponse,
  type MarketResponse,
  type SignalsResponse,
} from './schemas'

export * from './schemas'

/** Fixtures shaped exactly like real responses; used by tests and `NEXT_PUBLIC_USE_FIXTURES=true`. */
export const fixtures = {
  proof: proofFixture,
  proofPopulated: proofPopulatedFixture,
  prediction: predictionFixture,
  rugRadar: rugRadarFixture,
  market: marketFixture,
  burn: burnFixture,
  pricing: pricingFixture,
  signals: signalsFixture,
  ask: askFixture,
  askPlan: askPlanFixture,
  leaderboard: leaderboardFixture,
  nonce: nonceFixture,
  session: sessionFixture,
  me: meFixture,
  proPlan: proPlanFixture,
  proSubscribe: proSubscribeFixture,
  telegramLink: telegramLinkFixture,
  alert: alertFixture,
  signalsWhales: signalsWhalesFixture,
} as const

/** One raw SSE event (`event:`, `id:`, `data:`). Comment lines (`:`) are ignored. */
export interface SseMessage {
  event: string
  id: string | null
  data: string
}

/** Parses SSE text incrementally. Call `push` with a chunk of text; it returns the events that are now complete. */
export function createSseParser() {
  let buf = ''
  return {
    push(chunk: string): SseMessage[] {
      buf += chunk.replace(/\r\n/g, '\n')
      const out: SseMessage[] = []
      let i: number
      while ((i = buf.indexOf('\n\n')) !== -1) {
        const block = buf.slice(0, i)
        buf = buf.slice(i + 2)
        let event = 'message'
        let id: string | null = null
        const data: string[] = []
        for (const line of block.split('\n')) {
          if (line === '' || line.startsWith(':')) continue
          const c = line.indexOf(':')
          const field = c === -1 ? line : line.slice(0, c)
          const value = c === -1 ? '' : line.slice(c + 1).replace(/^ /, '')
          if (field === 'event') event = value
          else if (field === 'id') id = value
          else if (field === 'data') data.push(value)
        }
        if (data.length > 0) out.push({ event, id, data: data.join('\n') })
      }
      return out
    },
  }
}

export interface ApiClientOptions {
  /** API base URL (e.g. NEXT_PUBLIC_API_URL). Ignored when useFixtures. */
  baseUrl?: string
  useFixtures?: boolean
  /** /proof fixture variant: 'empty' (default, before the first call is scored) or 'populated'. */
  proofFixture?: 'empty' | 'populated'
  fetchImpl?: typeof fetch
  /** Signals API key (x-api-key header). Only sent to /signals. */
  apiKey?: string
}

/** Usable in the browser and on the server. Every response is validated with zod (external input). */
export function createApiClient(opts: ApiClientOptions = {}) {
  const f = opts.fetchImpl ?? fetch
  async function get<T>(path: string, schema: z.ZodType<T>, fixture: unknown): Promise<T> {
    if (opts.useFixtures) return schema.parse(fixture)
    if (!opts.baseUrl) throw new Error('API baseUrl is not set')
    const headers: Record<string, string> = { accept: 'application/json' }
    if (opts.apiKey && path.startsWith('/signals')) headers['x-api-key'] = opts.apiKey
    const res = await f(`${opts.baseUrl.replace(/\/$/, '')}${path}`, { headers })
    if (!res.ok) throw new Error(`API ${path}: HTTP ${res.status}`)
    return schema.parse(await res.json())
  }
  const base = () => {
    if (!opts.baseUrl) throw new Error('API baseUrl is not set')
    return opts.baseUrl.replace(/\/$/, '')
  }
  async function send<T>(method: 'GET' | 'POST', path: string, schema: z.ZodType<T> | null, o: { body?: unknown; token?: string } = {}): Promise<T> {
    const headers: Record<string, string> = { accept: 'application/json' }
    if (o.body !== undefined) headers['content-type'] = 'application/json'
    if (o.token) headers.authorization = `Bearer ${o.token}`
    const res = await f(`${base()}${path}`, { method, headers, ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}) })
    if (!res.ok) throw new Error(`API ${path}: HTTP ${res.status}`)
    return schema ? schema.parse(await res.json()) : (undefined as T)
  }

  /**
   * POST /ask: paid. With `req.txHash`: the USDG payment tx must already be confirmed.
   * Without txHash: free holder credit, needs a login session `token`.
   */
  async function ask(req: AskRequest, token?: string): Promise<AskResponse> {
    if (opts.useFixtures) return askResponseSchema.parse(askFixture)
    return send('POST', '/ask', askResponseSchema, { body: req, ...(token ? { token } : {}) })
  }
  /** Wallet login (SIWE): getNonce -> wallet signature -> verify -> bearer session. */
  async function getNonce(): Promise<NonceResponse> {
    if (opts.useFixtures) return nonceResponseSchema.parse(nonceFixture)
    return send('GET', '/auth/nonce', nonceResponseSchema)
  }
  async function verify(req: VerifyRequest): Promise<SessionResponse> {
    if (opts.useFixtures) return sessionResponseSchema.parse(sessionFixture)
    return send('POST', '/auth/verify', sessionResponseSchema, { body: req })
  }
  async function me(token: string): Promise<MeResponse> {
    if (opts.useFixtures) return meResponseSchema.parse(meFixture)
    return send('GET', '/me', meResponseSchema, { token })
  }
  async function logout(token: string): Promise<void> {
    if (opts.useFixtures) return
    await send('POST', '/auth/logout', null, { token, body: {} })
  }
  /** Elysia Pro plan (price, recipient, chain) to build the USDG transfer. */
  async function getAskPlan(): Promise<AskPlanResponse> {
    if (opts.useFixtures) return askPlanResponseSchema.parse(askPlanFixture)
    return send('GET', '/ask/plan', askPlanResponseSchema)
  }

  async function getProPlan(): Promise<ProPlanResponse> {
    if (opts.useFixtures) return proPlanResponseSchema.parse(proPlanFixture)
    return send('GET', '/pro/plan', proPlanResponseSchema)
  }
  /** Register a confirmed USDG payment; needs a login session. Extends the active period. */
  async function proSubscribe(req: ProSubscribeRequest, token: string): Promise<ProSubscribeResponse> {
    if (opts.useFixtures) return proSubscribeResponseSchema.parse(proSubscribeFixture)
    return send('POST', '/pro/subscribe', proSubscribeResponseSchema, { body: req, token })
  }
  /** Telegram link code for an active subscriber. */
  async function linkTelegram(token: string): Promise<TelegramLinkResponse> {
    if (opts.useFixtures) return telegramLinkResponseSchema.parse(telegramLinkFixture)
    return send('POST', '/pro/telegram/link', telegramLinkResponseSchema, { token, body: {} })
  }
  async function unlinkTelegram(token: string): Promise<void> {
    if (opts.useFixtures) return
    await send('POST', '/pro/telegram/unlink', null, { token, body: {} })
  }
  /**
   * Real-time Pro alerts (SSE over fetch so the Authorization header can be sent; EventSource cannot).
   * Resolves when the stream closes or `signal` is aborted. `lastEventId` resumes from the last alert received.
   */
  async function streamAlerts(o: { token: string; onAlert: (a: AlertEvent) => void; signal?: AbortSignal; lastEventId?: number }): Promise<void> {
    if (opts.useFixtures) {
      o.onAlert(alertEventSchema.parse(alertFixture))
      return
    }
    const headers: Record<string, string> = { accept: 'text/event-stream', authorization: `Bearer ${o.token}` }
    if (o.lastEventId !== undefined) headers['last-event-id'] = String(o.lastEventId)
    const res = await f(`${base()}/alerts/stream`, { headers, ...(o.signal ? { signal: o.signal } : {}) })
    if (!res.ok || !res.body) throw new Error(`API /alerts/stream: HTTP ${res.status}`)
    const parser = createSseParser()
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      for (const m of parser.push(value)) {
        if (m.event !== 'alert') continue
        const parsed = alertEventSchema.safeParse(JSON.parse(m.data))
        if (parsed.success) o.onAlert(parsed.data)
      }
    }
  }
  return {
    getProPlan,
    getAskPlan,
    proSubscribe,
    linkTelegram,
    unlinkTelegram,
    streamAlerts,
    ask,
    getNonce,
    verify,
    me,
    logout,
    getProof: (): Promise<ProofResponse> =>
      get('/proof', proofResponseSchema, opts.proofFixture === 'populated' ? proofPopulatedFixture : proofFixture),
    getPrediction: (id: number): Promise<PredictionResponse> => get(`/predictions/${id}`, predictionResponseSchema, predictionFixture),
    getRugRadar: (): Promise<RugRadarResponse> => get('/rug-radar', rugRadarResponseSchema, rugRadarFixture),
    getMarket: (): Promise<MarketResponse> => get('/market', marketResponseSchema, marketFixture),
    getLeaderboard: (): Promise<LeaderboardResponse> => get('/leaderboard', leaderboardResponseSchema, leaderboardFixture),
    getBurn: (): Promise<BurnResponse> => get('/burn', burnResponseSchema, burnFixture),
    getPricing: (): Promise<PricingResponse> => get('/pricing', pricingResponseSchema, pricingFixture),
    getSignals: (): Promise<SignalsResponse> => get('/signals', signalsResponseSchema, signalsFixture),
    getSignalsWhales: (): Promise<SignalsWhalesResponse> => get('/signals/whales', signalsWhalesResponseSchema, signalsWhalesFixture),
  }
}

export type ApiClient = ReturnType<typeof createApiClient>

import { describe, expect, it } from 'vitest'
import {
  burnResponseSchema,
  pricingResponseSchema,
  createApiClient,
  fixtures,
  predictionResponseSchema,
  proofResponseSchema,
  rugRadarResponseSchema,
  marketResponseSchema,
  signalsResponseSchema,
  askResponseSchema,
  meResponseSchema,
  nonceResponseSchema,
  sessionResponseSchema,
  leaderboardResponseSchema,
  askPlanResponseSchema,
} from '../src'

describe('fixtures match the response schema', () => {
  it('proof (empty and filled)', () => {
    expect(() => proofResponseSchema.parse(fixtures.proof)).not.toThrow()
    expect(() => proofResponseSchema.parse(fixtures.proofPopulated)).not.toThrow()
  })
  it('prediction', () => expect(() => predictionResponseSchema.parse(fixtures.prediction)).not.toThrow())
  it('rug-radar', () => expect(() => rugRadarResponseSchema.parse(fixtures.rugRadar)).not.toThrow())
  it('ask-plan', () => expect(() => askPlanResponseSchema.parse(fixtures.askPlan)).not.toThrow())
  it('market', () => expect(() => marketResponseSchema.parse(fixtures.market)).not.toThrow())
  it('burn', () => expect(() => burnResponseSchema.parse(fixtures.burn)).not.toThrow())
  it('pricing', () => expect(() => pricingResponseSchema.parse(fixtures.pricing)).not.toThrow())
  it('leaderboard', () => expect(() => leaderboardResponseSchema.parse(fixtures.leaderboard)).not.toThrow())
  it('wallet login and me', () => {
    expect(() => nonceResponseSchema.parse(fixtures.nonce)).not.toThrow()
    expect(() => sessionResponseSchema.parse(fixtures.session)).not.toThrow()
    expect(() => meResponseSchema.parse(fixtures.me)).not.toThrow()
  })
  it('ask', () => expect(() => askResponseSchema.parse(fixtures.ask)).not.toThrow())
  it('signals', () => expect(() => signalsResponseSchema.parse(fixtures.signals)).not.toThrow())
})

describe('createApiClient', () => {
  it('fixture mode returns validated data without a network', async () => {
    const c = createApiClient({ useFixtures: true })
    expect((await c.getProof()).stats.winRate).toBeNull()
    expect((await c.getRugRadar()).items[0]?.riskDataAvailable).toBe(false)
    expect((await c.getMarket()).assets[0]?.symbol).toBe('NVDA')
    expect((await c.getPrediction(7)).revealed?.won).toBe(true)
  })

  it('filled proof variant', async () => {
    const c = createApiClient({ useFixtures: true, proofFixture: 'populated' })
    const p = await c.getProof()
    expect(p.formatted.winRate).toBe('62.5%')
    expect(p.current?.day).toBe(1)
  })

  it('calls baseUrl and validates the response', async () => {
    const urls: string[] = []
    const c = createApiClient({
      baseUrl: 'https://api.example.test/',
      fetchImpl: (async (u: string) => {
        urls.push(u)
        return new Response(JSON.stringify(fixtures.burn), { status: 200 })
      }) as unknown as typeof fetch,
    })
    await c.getBurn()
    expect(urls).toEqual(['https://api.example.test/burn'])
  })

  it('rejects a response with the wrong shape', async () => {
    const c = createApiClient({
      baseUrl: 'https://api.example.test',
      fetchImpl: (async () => new Response(JSON.stringify({ nope: 1 }), { status: 200 })) as unknown as typeof fetch,
    })
    await expect(c.getProof()).rejects.toThrow()
  })

  it('HTTP errors are thrown', async () => {
    const c = createApiClient({
      baseUrl: 'https://api.example.test',
      fetchImpl: (async () => new Response('x', { status: 503 })) as unknown as typeof fetch,
    })
    await expect(c.getBurn()).rejects.toThrow(/503/)
  })
})

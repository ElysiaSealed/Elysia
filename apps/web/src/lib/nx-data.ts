import { createApiClient, type ProofResponse } from '@elysia/api-client'

/** API data used by the motion script. All optional: without data the design shows its example. */
export interface NxData {
  /** Newest commit for the commit card; null = design example (labelled Example). */
  latest: {
    hash: string
    committedAt: string
    maturesAt: string
    horizonDays: number
    status: 'committed' | 'posted' | 'revealed'
    /** Asset and direction exist only after the reveal; before that they are sealed. */
    revealed: { assetSymbol: string; direction: 'up' | 'down' } | null
  } | null
  /** Win rate 0..1 for the gauge; null = no scored call yet. */
  winRate: number | null
  winRateText: string | null
  avgReturnText: string | null
  scored: number
}

export const EMPTY_NX_DATA: NxData = {
  latest: null,
  winRate: null,
  winRateText: null,
  avgReturnText: null,
  scored: 0,
}

export function toNxData(proof: ProofResponse): NxData {
  const p = proof.current?.prediction
  return {
    latest: p
      ? {
          hash: p.hash,
          committedAt: p.committedAt,
          maturesAt: p.maturesAt,
          horizonDays: p.horizonDays,
          status: p.status,
          revealed: p.revealed ? { assetSymbol: p.revealed.assetSymbol, direction: p.revealed.direction } : null,
        }
      : null,
    winRate: proof.stats.winRate,
    winRateText: proof.formatted.winRate,
    avgReturnText: proof.formatted.avgReturn,
    scored: proof.stats.scored,
  }
}

/** Fixture when NEXT_PUBLIC_USE_FIXTURES=true, otherwise the real API. A failed fetch does not break the page. */
export async function loadNxData(): Promise<NxData> {
  const client = createApiClient({
    useFixtures: process.env.NEXT_PUBLIC_USE_FIXTURES === 'true',
    baseUrl: process.env.NEXT_PUBLIC_API_URL,
    proofFixture: process.env.FIXTURE_PROOF === 'populated' ? 'populated' : 'empty',
  })
  try {
    return toNxData(await client.getProof())
  } catch {
    return EMPTY_NX_DATA
  }
}

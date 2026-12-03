import { createApiClient } from '@elysia/api-client'

/** API client for server pages. Fixtures when NEXT_PUBLIC_USE_FIXTURES=true; otherwise the real API. */
export const api = () =>
  createApiClient({
    useFixtures: process.env.NEXT_PUBLIC_USE_FIXTURES === 'true',
    baseUrl: process.env.NEXT_PUBLIC_API_URL,
    proofFixture: process.env.FIXTURE_PROOF === 'populated' ? 'populated' : 'empty',
  })

/** A failed fetch does not break the page: the result is null and the page shows an "unavailable" state. */
export async function safe<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p
  } catch {
    return null
  }
}

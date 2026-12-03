import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { costLog, postQueue, proAlerts } from '@elysia/db'
import { eq } from 'drizzle-orm'
import { publishDue, type CycleDeps, type PublishDeps } from '../src/cycle'
import { XApiError, type XClient } from '../src/x'
import { testDb } from './test-db'

const { db, client, configured } = testDb()
let dbUp = !configured
if (configured) try {
  await client`select 1`
  dbUp = true
} catch {
  console.warn('Test Postgres unavailable: publisher tests skipped')
}

const T0 = new Date('2026-11-02T12:00:00Z')
const MIN = 60_000

const fakeX = (impl?: (text: string) => Promise<{ id: string }>) => {
  const sent: string[] = []
  const x: XClient = {
    post: async (text) => {
      sent.push(text)
      return impl ? impl(text) : { id: String(1000 + sent.length) }
    },
  }
  return { x, sent }
}

const deps = (publish?: CycleDeps['publish']) => ({ db, mode: 'live', ...(publish ? { publish } : {}) }) as unknown as CycleDeps

async function seed(kind: string, content: string, mode: 'dry' | 'live' = 'live') {
  const [row] = await db
    .insert(postQueue)
    .values({ kind, content, status: 'approved', mode, scheduledAt: new Date(T0.getTime() - 1) })
    .returning({ id: postQueue.id })
  return row!.id
}
const statusOf = async (id: number) => (await db.select().from(postQueue).where(eq(postQueue.id, id)))[0]!

describe.skipIf(!dbUp)('X publisher (live mode)', () => {
  beforeEach(async () => {
    await db.delete(proAlerts)
    await db.delete(postQueue)
    await db.delete(costLog)
  })
  afterAll(async () => {
    await db.delete(proAlerts)
    await db.delete(postQueue)
    await db.delete(costLog)
    await client.end()
  })

  it('the publisher needs only the db and a policy: publishes without ledger or commit-reveal', async () => {
    const id = await seed('pulse', 'halo')
    const { x, sent } = fakeX()
    const minimal: PublishDeps = { db, publish: { x, liveCap: 2, minGapMs: 30 * MIN, kinds: ['pulse'] } }
    expect(await publishDue(minimal, T0)).toEqual([id])
    expect(sent).toEqual(['halo'])
  })

  it('without a publishing policy (no X credentials) live posts wait and the cycle does not fail', async () => {
    const id = await seed('daily_summary', 'a')
    expect(await publishDue(deps(), T0)).toEqual([])
    expect((await statusOf(id)).status).toBe('approved')
  })

  it('Telegram-only (X disabled): post goes to the public channel, X is never called, no x_api cost', async () => {
    const id = await seed('pulse', 'halo')
    const mirrored: string[] = []
    const backup = { send: async (t: string) => void mirrored.push(t) }
    expect(await publishDue({ db, backup, publish: { liveCap: 5, minGapMs: 30 * MIN } }, T0)).toEqual([id])
    expect(mirrored).toEqual(['halo'])
    expect((await statusOf(id)).status).toBe('posted')
    expect(await db.select().from(costLog)).toHaveLength(0)
  })

  it('Telegram-only without a channel: post stays queued instead of being lost', async () => {
    const id = await seed('pulse', 'halo')
    expect(await publishDue({ db, publish: { liveCap: 5, minGapMs: 30 * MIN } }, T0)).toEqual([])
    expect((await statusOf(id)).status).toBe('approved')
  })

  it('post cap: stops once reached, the rest stay queued', async () => {
    const { x, sent } = fakeX()
    const [a, b, c] = [await seed('daily_summary', 'one'), await seed('daily_summary', 'two'), await seed('daily_summary', 'three')]
    const published = await publishDue(deps({ x, liveCap: 2, minGapMs: 0 }), T0)
    expect(published).toEqual([a, b])
    expect(sent).toEqual(['one', 'two'])
    expect((await statusOf(c)).status).toBe('approved')
    // the cap is full: the next cycle sends nothing
    expect(await publishDue(deps({ x, liveCap: 2, minGapMs: 0 }), new Date(T0.getTime() + 60 * MIN))).toEqual([])
    expect(sent).toHaveLength(2)
    // cap raised: the waiting post is published
    expect(await publishDue(deps({ x, liveCap: 3, minGapMs: 0 }), new Date(T0.getTime() + 60 * MIN))).toEqual([c])
  })

  it('liveCap 0 = no live posts', async () => {
    const { x, sent } = fakeX()
    const id = await seed('daily_summary', 'a')
    expect(await publishDue(deps({ x, liveCap: 0, minGapMs: 0 }), T0)).toEqual([])
    expect(sent).toEqual([])
    expect((await statusOf(id)).status).toBe('approved')
  })

  it('minimum gap of 30 minutes: one post per gap', async () => {
    const { x, sent } = fakeX()
    const policy = { x, liveCap: 10, minGapMs: 30 * MIN }
    const [a, b] = [await seed('daily_summary', 'one'), await seed('daily_summary', 'two')]
    expect(await publishDue(deps(policy), T0)).toEqual([a])
    expect(await publishDue(deps(policy), new Date(T0.getTime() + 29 * MIN))).toEqual([])
    expect(await publishDue(deps(policy), new Date(T0.getTime() + 30 * MIN))).toEqual([b])
    expect(sent).toEqual(['one', 'two'])
  })

  it('only allowed post kinds go out; others stay queued', async () => {
    const { x, sent } = fakeX()
    const pred = await seed('prediction', 'a prediction')
    const sum = await seed('daily_summary', 'summary')
    expect(await publishDue(deps({ x, liveCap: 10, minGapMs: 0, kinds: ['daily_summary', 'pons_report'] }), T0)).toEqual([sum])
    expect(sent).toEqual(['summary'])
    expect((await statusOf(pred)).status).toBe('approved')
  })

  it('the X post id is stored, the cost recorded, and the post is not sent twice', async () => {
    const { x, sent } = fakeX(async () => ({ id: '777' }))
    const id = await seed('daily_summary', 'a')
    await publishDue(deps({ x, liveCap: 10, minGapMs: 0 }), T0)
    await publishDue(deps({ x, liveCap: 10, minGapMs: 0 }), new Date(T0.getTime() + MIN))
    const row = await statusOf(id)
    expect(row.status).toBe('posted')
    expect(row.externalId).toBe('777')
    expect(sent).toHaveLength(1)
    const costs = await db.select().from(costLog)
    expect(costs.map((c) => [c.category, c.ref, c.usdMicros])).toEqual([['x_api', 'post', 15_000n]])
  })

  it('transient error: the post returns to the queue and is retried; not counted toward the cap', async () => {
    let fail = true
    const { x } = fakeX(async () => {
      if (fail) throw new XApiError('X answered 503', 503, true)
      return { id: '5' }
    })
    const id = await seed('daily_summary', 'a')
    expect(await publishDue(deps({ x, liveCap: 1, minGapMs: 0 }), T0)).toEqual([])
    const row = await statusOf(id)
    expect([row.status, row.postedAt, row.externalId]).toEqual(['approved', null, null])
    fail = false
    expect(await publishDue(deps({ x, liveCap: 1, minGapMs: 0 }), new Date(T0.getTime() + MIN))).toEqual([id])
  })

  it('permanent error (e.g. duplicate): the post is rejected and not retried forever', async () => {
    const { x, sent } = fakeX(async () => {
      throw new XApiError('X rejected the post (403): duplicate content', 403, false)
    })
    const id = await seed('daily_summary', 'a')
    expect(await publishDue(deps({ x, liveCap: 10, minGapMs: 0 }), T0)).toEqual([])
    expect((await statusOf(id)).status).toBe('rejected')
    expect(await publishDue(deps({ x, liveCap: 10, minGapMs: 0 }), new Date(T0.getTime() + MIN))).toEqual([])
    expect(sent).toHaveLength(1)
  })

  it('rejects stale live posts, even while paused, and sends only fresh ones', async () => {
    const { x, sent } = fakeX()
    const old = await seed('daily_summary', 'old')
    const fresh = await seed('daily_summary', 'fresh')
    await db.update(postQueue).set({ createdAt: new Date(T0.getTime() - 13 * 60 * MIN) }).where(eq(postQueue.id, old))
    await db.update(postQueue).set({ createdAt: new Date(T0.getTime() - 11 * 60 * MIN) }).where(eq(postQueue.id, fresh))
    const policy = { x, minGapMs: 0, maxAgeMs: 12 * 60 * MIN }
    expect(await publishDue(deps({ ...policy, liveCap: 0 }), T0)).toEqual([])
    expect((await statusOf(old)).status).toBe('rejected')
    expect((await statusOf(fresh)).status).toBe('approved')
    expect(await publishDue(deps({ ...policy, liveCap: 10 }), T0)).toEqual([fresh])
    expect(sent).toEqual(['fresh'])
  })

  it('halts after an account block: the failed post is not retried and the rest stay queued', async () => {
    const { x, sent } = fakeX(async () => {
      throw new XApiError('X rejected the post (403): temporarily locked', 403, false, true)
    })
    const policy = { x, liveCap: 10, minGapMs: 0 }
    const [a, b] = [await seed('daily_summary', 'one'), await seed('daily_summary', 'two')]
    await publishDue(deps(policy), T0)
    await publishDue(deps(policy), new Date(T0.getTime() + MIN))
    expect(sent).toEqual(['one'])
    expect((await statusOf(a)).status).toBe('rejected')
    expect((await statusOf(b)).status).toBe('approved')
  })

  it('dry posts never touch X', async () => {
    const { x, sent } = fakeX()
    const id = await seed('daily_summary', 'a', 'dry')
    expect(await publishDue(deps({ x, liveCap: 0, minGapMs: 0 }), T0)).toEqual([id])
    expect(sent).toEqual([])
    expect((await statusOf(id)).externalId).toBe(`dry-${id}`)
  })
})

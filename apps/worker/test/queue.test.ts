import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { postQueue, proAlerts, predictions, riskguardLog } from '@elysia/db'
import {
  POST_GAP_MS,
  PUBLIC_POST_DELAY_MS,
  PipelineError,
  approvePost,
  configurePostGap,
  configureRiskGuard,
  dueForPublish,
  enqueuePost,
  getPost,
  listPending,
  rejectPost,
  releaseDueAlerts,
  type Db,
} from '../src/queue'
import { testDb } from './test-db'

const { db, client, configured } = testDb()

let dbUp = !configured
if (configured) try {
  await client`select 1`
  dbUp = true
} catch {
  console.warn('Test Postgres unavailable: queue tests are skipped')
}

const NFA = 'Bukan nasihat keuangan.'
const T0 = new Date('2026-11-01T00:00:00Z')

async function insertPrediction(over: Partial<typeof predictions.$inferInsert> = {}) {
  const [row] = await db
    .insert(predictions)
    .values({ hash: `0x${Math.random().toString(16).slice(2).padEnd(64, '0')}`, preimageEncrypted: 'enc', ...over })
    .returning({ id: predictions.id })
  return row!.id
}

describe.skipIf(!dbUp)('approval queue', () => {
  beforeAll(() => undefined)
  beforeEach(async () => {
    await db.delete(proAlerts)
    await db.delete(postQueue)
    await db.delete(riskguardLog)
    await db.delete(predictions)
  })
  afterAll(async () => {
    await client.end()
  })

  const summary = (text: string) =>
    ({ kind: 'daily_summary', mode: 'dry', now: T0, input: { type: 'daily_summary', text, dataComplete: true } }) as const

  it('a safe post becomes pending_approval (mode all) and is scheduled +15 minutes', async () => {
    const r = await enqueuePost(db, summary('DEX vs oracle gap NVDA 0.4%.'))
    expect(r.status).toBe('pending_approval')
    const post = await getPost(db, r.id)
    expect(post?.scheduledAt?.getTime()).toBe(T0.getTime() + PUBLIC_POST_DELAY_MS)
    expect(post?.mode).toBe('dry')
  })

  it('APPROVAL_MODE=risky: a safe post is approved at once (and becomes a Pro alert), mention replies still wait for a human, blocked ones stay rejected', async () => {
    configureRiskGuard({ approvalMode: 'risky' })
    try {
      const ok = await enqueuePost(db, summary('DEX vs oracle gap NVDA 0.4%.'))
      expect(ok.status).toBe('approved')
      expect((await db.select().from(proAlerts)).map((a) => a.postId)).toEqual([ok.id])
      const reply = await enqueuePost(db, {
        kind: 'mention_reply',
        mode: 'dry',
        now: T0,
        input: { type: 'mention_reply', text: 'Not enough data on this contract. Elysia does not guess.', dataComplete: false },
      })
      expect(reply.status).toBe('pending_approval')
      expect((await enqueuePost(db, summary('Sekarang waktunya beli NVDA'))).status).toBe('rejected')
    } finally {
      configureRiskGuard({})
    }
  })

  it('a post blocked by RiskGuard is rejected at once and cannot be approved', async () => {
    const r = await enqueuePost(db, summary('Sekarang waktunya beli NVDA'))
    expect(r.status).toBe('rejected')
    expect(r.decision.reasons).toContain('ADVICE_PHRASE')
    expect(await listPending(db)).toHaveLength(0)
    await expect(approvePost(db, r.id)).rejects.toThrow(PipelineError)
    expect((await getPost(db, r.id))?.status).toBe('rejected')
  })

  it('every decision is recorded in riskguard_log without the original text', async () => {
    await enqueuePost(db, summary('Sekarang waktunya beli NVDA'))
    await enqueuePost(db, summary('DEX vs oracle gap NVDA 0.4%.'))
    const logs = await db.select().from(riskguardLog)
    expect(logs).toHaveLength(2)
    expect(logs.map((l) => l.allowed).sort()).toEqual([false, true])
    expect(JSON.stringify(logs)).not.toContain('beli NVDA')
  })

  it('mode risky: a safe summary is approved at once', async () => {
    const r = await enqueuePost(db, { ...summary('DEX vs oracle gap NVDA 0.4%.'), riskguardConfig: { approvalMode: 'risky' } })
    expect(r.status).toBe('approved')
  })

  it('approve, then dueForPublish only after the scheduled time', async () => {
    const r = await enqueuePost(db, summary('DEX vs oracle gap NVDA 0.4%.'))
    await approvePost(db, r.id, T0)
    expect(await dueForPublish(db, new Date(T0.getTime() + PUBLIC_POST_DELAY_MS - 1))).toHaveLength(0)
    expect(await dueForPublish(db, new Date(T0.getTime() + PUBLIC_POST_DELAY_MS))).toHaveLength(1)
  })

  it('late approval: the public time is 15 minutes after APPROVAL, and the Pro alert carries it', async () => {
    const r = await enqueuePost(db, summary('DEX vs oracle gap NVDA 0.4%.'))
    const approvedAt = new Date(T0.getTime() + 2 * 3_600_000) // approved 2 hours after creation
    await approvePost(db, r.id, approvedAt)
    const due = approvedAt.getTime() + PUBLIC_POST_DELAY_MS
    expect(await dueForPublish(db, new Date(due - 1))).toHaveLength(0)
    expect(await dueForPublish(db, new Date(due))).toHaveLength(1)
    const [alert] = await db.select().from(proAlerts).where(eq(proAlerts.postId, r.id))
    expect(alert?.publicAt?.getTime()).toBe(due)
  })

  it('slot: a 120 minute gap spaces posts, and each Pro alert is created only 15 minutes before its slot', async () => {
    configurePostGap(120 * 60_000)
    try {
      const risky = { now: T0, riskguardConfig: { approvalMode: 'risky' } } as const
      await enqueuePost(db, { ...summary('DEX vs oracle gap NVDA 0.4%.'), ...risky })
      const b = await enqueuePost(db, { ...summary('DEX vs oracle gap ETH 0.3%.'), ...risky })
      const slot = T0.getTime() + PUBLIC_POST_DELAY_MS + 120 * 60_000
      expect((await getPost(db, b.id))?.scheduledAt?.getTime()).toBe(slot)
      await releaseDueAlerts(db, new Date(slot - PUBLIC_POST_DELAY_MS - 1))
      expect(await db.select().from(proAlerts)).toHaveLength(1)
      await releaseDueAlerts(db, new Date(slot - PUBLIC_POST_DELAY_MS))
      const [alert] = await db.select().from(proAlerts).where(eq(proAlerts.postId, b.id))
      expect(alert?.publicAt?.getTime()).toBe(slot)
    } finally {
      configurePostGap(POST_GAP_MS)
    }
  })

  it('slot: a post held past its stored slot pushes the next one by the full gap', async () => {
    configurePostGap(120 * 60_000)
    try {
      const row = { kind: 'pulse', content: 'x', mode: 'dry' } as const
      const postedAt = new Date(T0.getTime() - 45 * 60_000)
      await db.insert(postQueue).values({ ...row, status: 'posted', postedAt })
      await db.insert(postQueue).values({ ...row, status: 'approved', scheduledAt: new Date(T0.getTime() + PUBLIC_POST_DELAY_MS) })
      const r = await enqueuePost(db, { ...summary('DEX vs oracle gap ETH 0.3%.'), riskguardConfig: { approvalMode: 'risky' } })
      expect((await getPost(db, r.id))?.scheduledAt?.getTime()).toBe(postedAt.getTime() + 2 * 120 * 60_000)
    } finally {
      configurePostGap(POST_GAP_MS)
    }
  })

  it('slots: two posts approved together publish 30 minutes apart, and the alert carries the same time', async () => {
    const a = await enqueuePost(db, { ...summary('DEX vs oracle gap NVDA 0.4%.'), kind: 'pulse', now: T0, riskguardConfig: { approvalMode: 'risky' } })
    const b = await enqueuePost(db, { ...summary('DEX vs oracle gap ETH 0.3%.'), kind: 'pulse', now: T0, riskguardConfig: { approvalMode: 'risky' } })
    const [pa, pb] = [await getPost(db, a.id), await getPost(db, b.id)]
    expect(pa?.scheduledAt?.getTime()).toBe(T0.getTime() + PUBLIC_POST_DELAY_MS)
    expect(pb?.scheduledAt?.getTime()).toBe(T0.getTime() + PUBLIC_POST_DELAY_MS + POST_GAP_MS)
    await releaseDueAlerts(db, new Date(T0.getTime() + POST_GAP_MS))
    const [alert] = await db.select().from(proAlerts).where(eq(proAlerts.postId, b.id))
    expect(alert?.publicAt?.getTime()).toBe(pb?.scheduledAt?.getTime())
  })

  it('slots: predictions and daily summaries go ahead of a pulse not yet alerted; the pulse moves', async () => {
    const pulse = await enqueuePost(db, { ...summary('DEX vs oracle gap NVDA 0.4%.'), kind: 'pulse', now: T0, riskguardConfig: { approvalMode: 'risky' } })
    const frozen = await getPost(db, pulse.id) // scheduled at T0+15 minutes: the alert is already out, so it is not moved
    const later = new Date(T0.getTime() + 20 * 60_000)
    const p2 = await enqueuePost(db, { ...summary('DEX vs oracle gap ETH 0.3%.'), kind: 'pulse', now: later, riskguardConfig: { approvalMode: 'risky' } })
    const daily = await enqueuePost(db, { ...summary('Stock Token NVDA oracle $161.40.'), now: later, riskguardConfig: { approvalMode: 'risky' } })
    const [rf, rp, rd] = [await getPost(db, pulse.id), await getPost(db, p2.id), await getPost(db, daily.id)]
    expect(rf?.scheduledAt?.getTime()).toBe(frozen?.scheduledAt?.getTime())
    expect(rd?.scheduledAt?.getTime()).toBe(frozen!.scheduledAt!.getTime() + POST_GAP_MS)
    expect(rp?.scheduledAt?.getTime()).toBe(rd!.scheduledAt!.getTime() + POST_GAP_MS)
  })

  it('reject removes it from the pending list; it cannot be approved twice', async () => {
    const r = await enqueuePost(db, summary('DEX vs oracle gap NVDA 0.4%.'))
    await rejectPost(db, r.id)
    expect(await listPending(db)).toHaveLength(0)
    await expect(approvePost(db, r.id)).rejects.toThrow(PipelineError)
  })

  describe('a prediction must be committed before it enters the queue', () => {
    const predInput = (text: string) => ({ type: 'prediction', text, dataComplete: true }) as const
    const text = `NVDA diprediksi ditutup lebih tinggi dalam 7 hari. ${NFA}`

    it('rejected without predictionId', async () => {
      await expect(enqueuePost(db, { kind: 'prediction', mode: 'dry', input: predInput(text) })).rejects.toThrow(PipelineError)
    })

    it('a draft (uncommitted) prediction is rejected', async () => {
      const id = await insertPrediction({ status: 'draft' })
      await expect(enqueuePost(db, { kind: 'prediction', mode: 'dry', predictionId: id, input: predInput(text) })).rejects.toThrow(
        /not committed/,
      )
      expect(await db.select().from(postQueue)).toHaveLength(0)
    })

    it('committed status without a tx hash is rejected', async () => {
      const id = await insertPrediction({ status: 'committed', commitTxHash: null })
      await expect(enqueuePost(db, { kind: 'prediction', mode: 'dry', predictionId: id, input: predInput(text) })).rejects.toThrow(
        PipelineError,
      )
    })

    it('a committed prediction with a tx hash is accepted', async () => {
      const id = await insertPrediction({ status: 'committed', commitTxHash: `0x${'ab'.repeat(32)}` })
      const r = await enqueuePost(db, { kind: 'prediction', mode: 'dry', predictionId: id, input: predInput(text) })
      expect(r.status).toBe('pending_approval')
      expect((await getPost(db, r.id))?.predictionId).toBe(id)
    })

    it('numbers not in the tool result facts are rejected; present ones are accepted', async () => {
      const id = await insertPrediction({ status: 'committed', commitTxHash: `0x${'ab'.repeat(32)}` })
      const bad = await enqueuePost(db, {
        kind: 'prediction',
        mode: 'dry',
        predictionId: id,
        input: { ...predInput('NVDA premium DEX 35 bps (+3,5%). Horizon 7 hari. ' + NFA), facts: ['35 bps', '0.35%', '7'] },
      })
      expect(bad.status).toBe('rejected')
      expect(bad.decision.reasons).toContain('NUMBER_UNTRACED')

      const good = await enqueuePost(db, {
        kind: 'prediction',
        mode: 'dry',
        predictionId: id,
        input: { ...predInput('NVDA premium DEX 35 bps (0.35%). Horizon 7 hari. ' + NFA), facts: ['35 bps', '0.35%', '7'] },
      })
      expect(good.status).toBe('pending_approval')
    })

    it('a committed prediction whose text breaks RiskGuard stays rejected', async () => {
      const id = await insertPrediction({ status: 'committed', commitTxHash: `0x${'ab'.repeat(32)}` })
      const r = await enqueuePost(db, { kind: 'prediction', mode: 'dry', predictionId: id, input: predInput('NVDA pasti naik') })
      expect(r.status).toBe('rejected')
    })
  })
})

// Makes sure the Db type stays compatible with createDb.
export type _Check = Db

import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { postQueue, proAlerts, riskguardLog } from '@elysia/db'
import { enqueuePost, getPost } from '../src/queue'
import { DryTelegram, TelegramBot, approveAndAlert, mirrorToBackup } from '../src/telegram'
import { testDb } from './test-db'

const { db, client, configured } = testDb()
let dbUp = !configured
if (configured) try {
  await client`select 1`
  dbUp = true
} catch {
  console.warn('Test Postgres unavailable: telegram tests skipped')
}

describe.skipIf(!dbUp)('alert Pro (Telegram dry)', () => {
  beforeEach(async () => {
    await db.delete(proAlerts)
    await db.delete(postQueue)
    await db.delete(riskguardLog)
  })
  afterAll(async () => {
    await client.end()
  })

  const summary = (text: string) =>
    ({ kind: 'daily_summary', mode: 'dry', input: { type: 'daily_summary', text, dataComplete: true } }) as const

  it('approving then sends an alert with the post content', async () => {
    const r = await enqueuePost(db, summary('DEX vs oracle gap NVDA 0.4%.'))
    const tg = new DryTelegram()
    await approveAndAlert(db, tg, r.id)
    expect(tg.sent).toEqual(['DEX vs oracle gap NVDA 0.4%.'])
    expect((await getPost(db, r.id))?.status).toBe('approved')
  })

  it('a blocked post is never alerted', async () => {
    const r = await enqueuePost(db, summary('Sekarang waktunya beli NVDA'))
    const tg = new DryTelegram()
    await expect(approveAndAlert(db, tg, r.id)).rejects.toThrow()
    expect(tg.sent).toEqual([])
  })
})

describe('TelegramBot', () => {
  it('calls the Bot API and does not leak the token in error messages', async () => {
    const calls: string[] = []
    const ok = new TelegramBot('SECRET-TOKEN', '42', (async (u: string) => {
      calls.push(u)
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch)
    await ok.send('halo')
    expect(calls[0]).toContain('/botSECRET-TOKEN/sendMessage')

    const bad = new TelegramBot('SECRET-TOKEN', '42', (async () => new Response('x', { status: 401 })) as unknown as typeof fetch)
    await expect(bad.send('halo')).rejects.toThrow(/401/)
    await bad.send('x').catch((e: Error) => expect(e.message).not.toContain('SECRET-TOKEN'))
  })
})

describe('public backup channel', () => {
  it('dry mode only logs (nothing sent to the public channel); live sends; no notifier means none; a failure does not throw', async () => {
    const tg = new DryTelegram()
    expect(await mirrorToBackup({ mode: 'dry', notifier: tg }, 'body')).toBe('dry')
    expect(tg.sent).toEqual([]) // dry never touches the notifier
    expect(await mirrorToBackup({ mode: 'live', notifier: tg }, 'body')).toBe('sent')
    expect(tg.sent).toEqual(['body'])
    expect(await mirrorToBackup({ mode: 'live' }, 'body')).toBe('none')
    const boom = { send: async () => { throw new Error('Telegram HTTP 500') } }
    expect(await mirrorToBackup({ mode: 'live', notifier: boom }, 'body')).toBe('failed')
  })
})

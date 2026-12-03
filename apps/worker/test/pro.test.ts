import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import {
  indexerState,
  postQueue,
  proAlerts,
  proSubscriptions,
  riskguardLog,
  telegramLinkCodes,
  telegramLinks,
} from '@elysia/db'
import { dispatchProAlerts, handleTelegramUpdate, pollTelegram } from '../src/pro'
import { approvePost, enqueuePost, recordProAlert } from '../src/queue'
import { TelegramApi, TelegramError, type ChatSender, type TelegramUpdate } from '../src/telegram'
import { testDb } from './test-db'

const { db, client, configured } = testDb()
let dbUp = !configured
if (configured) try {
  await client`select 1`
  dbUp = true
} catch {
  console.warn('Test Postgres unavailable: worker Pro tests skipped')
}

const NOW = new Date('2026-12-01T12:00:00.000Z')
const MIN = 60_000
const DAY = 86_400_000
const A = '0x00000000000000000000000000000000000000b2'
const B = '0x00000000000000000000000000000000000000b3'
const C = '0x00000000000000000000000000000000000000b4'

/** Fake sender: records messages; `fail` maps a chatId to the error to throw. */
class FakeSender implements ChatSender {
  readonly sent: { chatId: string; text: string }[] = []
  constructor(private readonly fail: Record<string, Error> = {}) {}
  async sendMessage(chatId: string, text: string) {
    const f = this.fail[chatId]
    if (f) throw f
    this.sent.push({ chatId, text })
  }
}

const summary = (text: string) => ({ kind: 'daily_summary', mode: 'dry', input: { type: 'daily_summary', text, dataComplete: true } }) as const

async function addAlert(content: string, publicAt: Date | null) {
  const [post] = await db.insert(postQueue).values({ kind: 'daily_summary', content, mode: 'dry', status: 'approved', scheduledAt: publicAt }).returning()
  await recordProAlert(db, post!)
  return post!.id
}
const sub = (address: string, offsetMs: number) => db.insert(proSubscriptions).values({ address, expiresAt: new Date(NOW.getTime() + offsetMs) })
const link = (address: string, chatId: string) => db.insert(telegramLinks).values({ address, chatId })
const msg = (text: string, chatId = 777, type = 'private'): TelegramUpdate => ({ update_id: 1, message: { chat: { id: chatId, type }, text } })

async function clean() {
  await db.delete(proAlerts)
  await db.delete(postQueue)
  await db.delete(riskguardLog)
  await db.delete(proSubscriptions)
  await db.delete(telegramLinks)
  await db.delete(telegramLinkCodes)
  await db.delete(indexerState)
}

afterAll(async () => {
  if (dbUp) await clean()
  await client.end()
})

describe.skipIf(!dbUp)('a Pro alert is created when a post is approved', () => {
  beforeEach(clean)

  it('human approval creates an alert with a public time 15 minutes later; rejected, blocked and pending do not', async () => {
    const pending = await enqueuePost(db, { ...summary('NVDA summary one.'), now: NOW })
    expect(pending.status).toBe('pending_approval')
    expect(await db.select().from(proAlerts)).toHaveLength(0) // not approved yet: no alert

    // Approved 40 minutes after creation: the public time is still 15 minutes after APPROVAL (the Pro lead is not lost).
    const approvedAt = new Date(NOW.getTime() + 40 * MIN)
    await approvePost(db, pending.id, approvedAt)
    const [a] = await db.select().from(proAlerts)
    expect(a).toMatchObject({ postId: pending.id, kind: 'daily_summary', content: 'NVDA summary one.' })
    expect(a!.publicAt!.getTime()).toBe(approvedAt.getTime() + 15 * MIN)

    const blocked = await enqueuePost(db, { ...summary('Sekarang waktunya beli NVDA'), now: NOW })
    expect(blocked.status).toBe('rejected')
    expect(await db.select().from(proAlerts)).toHaveLength(1)
  })

  it('a post that passes automatically (approval mode risky) becomes an alert at once; idempotent per post', async () => {
    const r = await enqueuePost(db, { ...summary('NVDA summary two.'), now: NOW, riskguardConfig: { approvalMode: 'risky' } })
    expect(r.status).toBe('approved')
    const [post] = await db.select().from(postQueue)
    await recordProAlert(db, post!) // called again: no duplicate
    expect(await db.select().from(proAlerts)).toHaveLength(1)
  })
})

describe.skipIf(!dbUp)('dispatchProAlerts', () => {
  beforeEach(clean)
  const publicLater = new Date(NOW.getTime() + 15 * MIN)

  it('sends only to active subscribers who linked Telegram, with the public post time', async () => {
    await addAlert('Alert body.', publicLater)
    await sub(A, DAY) // active and linked
    await link(A, '111')
    await sub(B, -DAY) // expired and linked
    await link(B, '222')
    await link(C, '333') // linked without a subscription
    await sub('0x00000000000000000000000000000000000000b5', DAY) // active without Telegram

    const s = new FakeSender()
    const r = await dispatchProAlerts(db, s, NOW)
    expect(r).toEqual({ alerts: 1, sent: 1, failed: 0, skippedPublic: 0 })
    expect(s.sent).toEqual([{ chatId: '111', text: 'Alert body.\n\nPublic on X around 12:15 UTC.' }])
  })

  it('the alert is held until 15 minutes before the public time (queue slot), only then sent', async () => {
    await addAlert('Slot nanti.', new Date(NOW.getTime() + 45 * MIN))
    await sub(A, DAY)
    await link(A, '111')
    const s = new FakeSender()
    expect((await dispatchProAlerts(db, s, NOW)).alerts).toBe(0)
    expect((await dispatchProAlerts(db, s, new Date(NOW.getTime() + 30 * MIN))).sent).toBe(1)
  })

  it('each alert is claimed once: the second round does not resend', async () => {
    await addAlert('Just once.', publicLater)
    await sub(A, DAY)
    await link(A, '111')
    const s = new FakeSender()
    await dispatchProAlerts(db, s, NOW)
    const again = await dispatchProAlerts(db, s, NOW)
    expect(again.alerts).toBe(0)
    expect(s.sent).toHaveLength(1)
  })

  it('an alert whose public time has passed is not sent (the Pro value is getting it earlier)', async () => {
    await addAlert('Already stale.', new Date(NOW.getTime() - MIN))
    await sub(A, DAY)
    await link(A, '111')
    const s = new FakeSender()
    const r = await dispatchProAlerts(db, s, NOW)
    expect(r).toMatchObject({ alerts: 1, sent: 0, skippedPublic: 1 })
    expect(s.sent).toEqual([])
    expect((await db.select().from(proAlerts))[0]!.telegramDispatchedAt).not.toBeNull() // marked as done
  })

  it('403 (bot blocked) removes the link; other errors count as failed; the others still receive', async () => {
    await addAlert('For everyone.', publicLater)
    for (const [addr, chat] of [[A, '111'], [B, '222'], [C, '333']] as const) {
      await sub(addr, DAY)
      await link(addr, chat)
    }
    const s = new FakeSender({ '111': new TelegramError(403), '222': new TelegramError(500) })
    const r = await dispatchProAlerts(db, s, NOW)
    expect(r).toMatchObject({ sent: 1, failed: 2 })
    expect(s.sent.map((x) => x.chatId)).toEqual(['333'])
    const links = (await db.select().from(telegramLinks)).map((l) => l.chatId).sort()
    expect(links).toEqual(['222', '333']) // only the one that blocked the bot is unlinked
  })
})

describe.skipIf(!dbUp)('handleTelegramUpdate', () => {
  beforeEach(clean)
  const code = 'abcdef0123456789abcdef01'
  const putCode = (address: string, offsetMs = 10 * MIN) => db.insert(telegramLinkCodes).values({ code, address, expiresAt: new Date(NOW.getTime() + offsetMs) })

  it('/start <code> links the chat to the code owner address, then the code is spent', async () => {
    await sub(A, DAY)
    await putCode(A)
    const s = new FakeSender()
    await handleTelegramUpdate(db, s, msg(`/start ${code}`), NOW)
    expect(await db.select().from(telegramLinks)).toEqual([expect.objectContaining({ address: A, chatId: '777' })])
    expect(await db.select().from(telegramLinkCodes)).toHaveLength(0)
    expect(s.sent[0]!.text).toMatch(/^Connected/)

    await handleTelegramUpdate(db, s, msg(`/start ${code}`, 888), NOW) // the same code from another chat
    expect(s.sent[1]!.text).toMatch(/invalid or has expired/)
    expect(await db.select().from(telegramLinks)).toHaveLength(1)
  })

  it('an expired or unknown code is rejected', async () => {
    await sub(A, DAY)
    await putCode(A, -MIN)
    const s = new FakeSender()
    await handleTelegramUpdate(db, s, msg(`/start ${code}`), NOW)
    await handleTelegramUpdate(db, s, msg('/start zzzzzzzzzzzzzzzz'), NOW)
    expect(s.sent.map((x) => x.text.slice(0, 16))).toEqual(['That code is inv', 'That code is inv'])
    expect(await db.select().from(telegramLinks)).toHaveLength(0)
  })

  it('inactive subscription: no link', async () => {
    await sub(A, -DAY)
    await putCode(A)
    const s = new FakeSender()
    await handleTelegramUpdate(db, s, msg(`/start ${code}`), NOW)
    expect(s.sent[0]!.text).toMatch(/not active/)
    expect(await db.select().from(telegramLinks)).toHaveLength(0)
  })

  it('one chat has one address: linking the same chat to another address moves it', async () => {
    await sub(A, DAY)
    await sub(B, DAY)
    await link(A, '777')
    await db.insert(telegramLinkCodes).values({ code, address: B, expiresAt: new Date(NOW.getTime() + 10 * MIN) })
    await handleTelegramUpdate(db, new FakeSender(), msg(`/start ${code}`), NOW)
    expect(await db.select().from(telegramLinks)).toEqual([expect.objectContaining({ address: B, chatId: '777' })])
  })

  it('/stop disconnects; /start without a code and other messages get help; group chats are ignored', async () => {
    await link(A, '777')
    const s = new FakeSender()
    await handleTelegramUpdate(db, s, msg('/stop'), NOW)
    expect(await db.select().from(telegramLinks)).toHaveLength(0)
    await handleTelegramUpdate(db, s, msg('/start'), NOW)
    await handleTelegramUpdate(db, s, msg('halo'), NOW)
    expect(s.sent.slice(1).every((x) => x.text.startsWith('Elysia Pro alerts'))).toBe(true)
    const before = s.sent.length
    await handleTelegramUpdate(db, s, msg('/stop', 777, 'group'), NOW)
    await handleTelegramUpdate(db, s, { update_id: 2 }, NOW)
    expect(s.sent).toHaveLength(before)
  })
})

describe.skipIf(!dbUp)('pollTelegram', () => {
  beforeEach(clean)

  it('saves the cursor and uses it next round; one failed update does not block', async () => {
    await sub(A, DAY)
    await db.insert(telegramLinkCodes).values({ code: 'abcdef0123456789abcdef01', address: A, expiresAt: new Date(NOW.getTime() + 10 * MIN) })
    const offsets: number[] = []
    const queue: TelegramUpdate[][] = [
      [
        { update_id: 10, message: { chat: { id: 5, type: 'private' }, text: 'broken' } }, // sending the reply failed
        { update_id: 11, message: { chat: { id: 6, type: 'private' }, text: '/start abcdef0123456789abcdef01' } },
      ],
      [],
    ]
    const sent: string[] = []
    const api = {
      getUpdates: async (offset: number) => {
        offsets.push(offset)
        return queue.shift() ?? []
      },
      sendMessage: async (chatId: string) => {
        if (chatId === '5') throw new TelegramError(500)
        sent.push(chatId)
      },
    }
    expect(await pollTelegram(db, api, 0, () => NOW)).toBe(2)
    expect(await pollTelegram(db, api, 0, () => NOW)).toBe(0)
    expect(offsets).toEqual([0, 12])
    expect(sent).toEqual(['6'])
    expect(await db.select().from(telegramLinks)).toEqual([expect.objectContaining({ address: A, chatId: '6' })])
  })
})

describe('TelegramApi', () => {
  it('calls sendMessage/getUpdates; errors carry only the status, not the token', async () => {
    const calls: { url: string; body: unknown }[] = []
    const ok = new TelegramApi('SECRET-TOKEN', (async (u: string, init: { body: string }) => {
      calls.push({ url: u, body: JSON.parse(init.body) })
      return new Response(JSON.stringify({ ok: true, result: [{ update_id: 3 }] }), { status: 200 })
    }) as unknown as typeof fetch)
    await ok.sendMessage('42', 'halo')
    expect(await ok.getUpdates(7, 25)).toEqual([{ update_id: 3 }])
    expect(calls[0]!.url).toContain('/botSECRET-TOKEN/sendMessage')
    expect(calls[1]).toMatchObject({ body: { offset: 7, timeout: 25, allowed_updates: ['message'] } })

    const bad = new TelegramApi('SECRET-TOKEN', (async () => new Response('x', { status: 403 })) as unknown as typeof fetch)
    const err = await bad.sendMessage('42', 'x').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(TelegramError)
    expect((err as TelegramError).status).toBe(403)
    expect((err as Error).message).not.toContain('SECRET-TOKEN')
  })
})

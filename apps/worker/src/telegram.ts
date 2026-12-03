import type { Db, PostMode } from './queue'
import { PipelineError, approvePost, getPost } from './queue'

/** Notification channel (Telegram for Pro alerts and the backup channel). */
export interface Notifier {
  send(text: string): Promise<void>
}

/** Dry mode: log only, Telegram is not called. */
export class DryTelegram implements Notifier {
  readonly sent: string[] = []
  async send(text: string): Promise<void> {
    this.sent.push(text)
    console.log(`[telegram:dry] ${text}`)
  }
}

/** Telegram Bot API. The token is never logged; a person sets it through env (TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID). */
export class TelegramBot implements Notifier {
  constructor(
    private readonly token: string,
    private readonly chatId: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async send(text: string): Promise<void> {
    const res = await this.fetchImpl(`https://api.telegram.org/bot${this.token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: this.chatId, text, disable_web_page_preview: true }),
    })
    if (!res.ok) throw new Error(`Telegram HTTP ${res.status}`)
  }
}

/** Telegram Bot API error. HTTP status only; the URL (which contains the token) is never part of the message. */
export class TelegramError extends Error {
  constructor(readonly status: number) {
    super(`Telegram HTTP ${status}`)
  }
}

export interface TelegramUpdate {
  update_id: number
  message?: { chat: { id: number; type: string }; text?: string }
}

/** Sender of messages to a given chat (Pro subscribers). */
export interface ChatSender {
  sendMessage(chatId: string, text: string): Promise<void>
}

/** Telegram Bot API for the Pro bot: send to subscriber chats and read updates (`/start <code>`). The token is never logged. */
export class TelegramApi implements ChatSender {
  constructor(
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async call<T>(method: string, body: unknown): Promise<T> {
    const res = await this.fetchImpl(`https://api.telegram.org/bot${this.token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!res.ok) throw new TelegramError(res.status)
    return ((await res.json()) as { result: T }).result
  }

  async sendMessage(chatId: string, text: string): Promise<void> {
    await this.call('sendMessage', { chat_id: chatId, text, disable_web_page_preview: true })
  }

  /** Long polling: waits up to `timeoutSec` seconds for new updates with id >= offset. */
  getUpdates(offset: number, timeoutSec: number): Promise<TelegramUpdate[]> {
    return this.call('getUpdates', { offset, timeout: timeoutSec, allowed_updates: ['message'] })
  }
}

/**
 * PUBLIC backup channel (brief: Telegram as the backup channel for X). Sent together with the public post on X
 * (after the 15-minute delay), NOT at approval: a Pro alert must be earlier than the public one. Dry mode only logs:
 * sending to a public channel is publishing, so it only happens in live mode. A send failure does not stop the pipeline.
 */
export async function mirrorToBackup(opts: { mode: PostMode; notifier?: Notifier }, content: string): Promise<'sent' | 'dry' | 'none' | 'failed'> {
  if (opts.mode === 'dry') {
    console.log(`[telegram:backup:dry] ${content}`)
    return 'dry'
  }
  if (!opts.notifier) return 'none'
  try {
    await opts.notifier.send(content)
    return 'sent'
  } catch (e) {
    console.error('telegram backup failed:', e instanceof Error ? e.message : String(e))
    return 'failed'
  }
}

/**
 * Real-time Pro alert: sent when a post is approved, while the public post on X goes out 15 minutes later
 * (queue schedule). Only posts that passed RiskGuard and were approved ever get here.
 * `notifier` must be the PRIVATE Pro chat (TELEGRAM_PRO_CHAT_ID), not the public channel.
 */
export async function approveAndAlert(db: Db, notifier: Notifier, id: number): Promise<void> {
  await approvePost(db, id)
  const post = await getPost(db, id)
  if (!post) throw new PipelineError(`post ${id} does not exist`)
  await notifier.send(post.content)
}

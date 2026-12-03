import { createDb } from '@elysia/db'
import { configurePostGap, getPost, listPending, rejectPost } from '../queue'
import { DryTelegram, TelegramBot, approveAndAlert, type Notifier } from '../telegram'

const USAGE = `Elysia post approval CLI
  pnpm --filter @elysia/worker review list
  pnpm --filter @elysia/worker review show <id>
  pnpm --filter @elysia/worker review approve <id>
  pnpm --filter @elysia/worker review reject <id>`

const url = process.env.DATABASE_URL
if (!url) {
  console.error('DATABASE_URL is not set')
  process.exit(1)
}

// Use the same value as the worker, so an approval from this CLI gets the same slot spacing.
configurePostGap((Number(process.env.POST_INTERVAL_MINUTES) || 30) * 60_000)
const [cmd, idArg] = process.argv.slice(2)
const { db, client } = createDb(url)
// Pro alerts: a PRIVATE chat (TELEGRAM_PRO_CHAT_ID), not the public channel (TELEGRAM_CHAT_ID), because a Pro alert
// must be 15 minutes ahead of the public one. Without the token and Pro chat id: dry (log only).
const notifier: Notifier =
  process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_PRO_CHAT_ID
    ? new TelegramBot(process.env.TELEGRAM_BOT_TOKEN, process.env.TELEGRAM_PRO_CHAT_ID)
    : new DryTelegram()

function idOrExit(): number {
  const id = Number(idArg)
  if (!Number.isInteger(id) || id <= 0) {
    console.error(USAGE)
    process.exit(1)
  }
  return id
}

try {
  switch (cmd) {
    case 'list': {
      const rows = await listPending(db)
      if (rows.length === 0) console.log('No posts are waiting for approval.')
      for (const r of rows) {
        console.log(`#${r.id} [${r.kind}] mode=${r.mode} scheduled=${r.scheduledAt?.toISOString()}\n  ${r.content.replace(/\n/g, '\n  ')}\n`)
      }
      break
    }
    case 'show': {
      const row = await getPost(db, idOrExit())
      console.log(row ? JSON.stringify(row, null, 2) : 'Post not found.')
      break
    }
    case 'approve':
      await approveAndAlert(db, notifier, idOrExit())
      console.log(`Post #${idArg} approved.`)
      break
    case 'reject':
      await rejectPost(db, idOrExit())
      console.log(`Post #${idArg} rejected.`)
      break
    default:
      console.log(USAGE)
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : e)
  process.exitCode = 1
} finally {
  await client.end()
}

// Sends one test message to the Telegram channel using TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID from .env in ROOT.
// The token is never printed. Usage: pnpm telegram:test
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

let text
try {
  text = readFileSync(join(process.cwd(), '.env'), 'utf8')
} catch {
  console.error('No .env in this folder. Run from the project ROOT.')
  process.exit(1)
}
const get = (k) => text.split(/\r?\n/).find((l) => l.startsWith(`${k}=`))?.slice(k.length + 1).trim().replace(/^["']|["']$/g, '')
const token = get('TELEGRAM_BOT_TOKEN')
const chat = get('TELEGRAM_CHAT_ID')
if (!token || !chat) {
  console.error(`Empty in .env: ${!token ? 'TELEGRAM_BOT_TOKEN ' : ''}${!chat ? 'TELEGRAM_CHAT_ID' : ''}`)
  process.exit(1)
}
if (!/^\d+:[\w-]{30,}$/.test(token)) console.warn('Warning: the token has an unusual shape (it should be digits:letters-digits, without a "bot" prefix or spaces).')

const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ chat_id: chat, text: 'Elysia: bot connection test. You can ignore this message.' }),
})
const body = await res.json().catch(() => ({}))
if (body.ok) console.log(`Success: message sent to ${chat}.`)
else console.error(`Failed (HTTP ${res.status}): ${body.description ?? 'unknown'}`)
process.exit(body.ok ? 0 : 1)

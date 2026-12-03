// Elysia post approval CLI against the testnet Supabase database.
// DATABASE_URL is read from ~/.config/elysia/supabase-testnet.env (outside the repository); TELEGRAM_BOT_TOKEN and TELEGRAM_PRO_CHAT_ID
// from .env in ROOT (for the Pro alert on approval). Values are never printed.
// Usage:  pnpm review:testnet list | show <id> | approve <id> | reject <id>
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const read = (file) => {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}
const pick = (text, key) =>
  text.split(/\r?\n/).find((l) => l.startsWith(`${key}=`))?.slice(key.length + 1).trim().replace(/^["']|["']$/g, '')

const db = pick(read(join(homedir(), '.config', 'elysia', 'supabase-testnet.env')), 'DATABASE_URL')
if (!db) {
  console.error('DATABASE_URL not found in ~/.config/elysia/supabase-testnet.env')
  process.exit(1)
}
const dotenv = read(join(process.cwd(), '.env'))
const env = { ...process.env, DATABASE_URL: db }
for (const k of ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_PRO_CHAT_ID']) {
  const v = pick(dotenv, k)
  if (v) env[k] = v
}
if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_PRO_CHAT_ID) console.warn('Note: TELEGRAM_BOT_TOKEN/TELEGRAM_PRO_CHAT_ID are empty in .env, the Pro alert is only logged (dry).')

const child = spawn('pnpm', ['--filter', '@elysia/worker', 'review', ...process.argv.slice(2)], { stdio: 'inherit', env, shell: true })
child.on('exit', (code) => process.exit(code ?? 0))

// Runs the Pons V2 indexer on a local computer against the testnet Supabase database.
// DATABASE_URL is read from ~/.config/elysia/supabase-testnet.env (outside the repository) and is never printed.
// Usage: pnpm indexer:local            (start from the latest block)
//        pnpm indexer:local 102200000  (fetch history from that block)
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const file = join(homedir(), '.config', 'elysia','supabase-testnet.env')
let text
try {
  text = readFileSync(file, 'utf8')
} catch {
  console.error(`Cannot read ${file}`)
  process.exit(1)
}
const line = text.split(/\r?\n/).find((l) => l.startsWith('DATABASE_URL='))
if (!line) {
  console.error('DATABASE_URL is missing from the Supabase env file')
  process.exit(1)
}
const env = { ...process.env, DATABASE_URL: line.slice('DATABASE_URL='.length).replace(/^["']|["']$/g, '') }
// CHAIN_ENV is not set here: the indexer default (mainnet) applies unless you set CHAIN_ENV in your shell.
if (process.argv[2]) env.INDEXER_START_BLOCK = process.argv[2]

console.log('local indexer -> database from ~/.config/elysia (chain follows CHAIN_ENV, default mainnet). Press Ctrl+C to stop.')
const child = spawn('pnpm', ['--filter', '@elysia/indexer', 'start'], { stdio: 'inherit', env, shell: true })
child.on('exit', (code) => process.exit(code ?? 0))

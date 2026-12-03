import { createDb } from '@elysia/db'
import { readFileSync } from 'node:fs'
import { addCall, addKol, importKolCsv, scoreDueKolCalls } from '../kol'
import { MAINNET_ORACLE_ASSETS, createFeedReader } from '../oracle'

const USAGE = `KOL CLI (Elysia vs KOL). Only KOLs who agreed to be scored.
  pnpm --filter @elysia/worker kol add-kol <handle> "<display name>"
  pnpm --filter @elysia/worker kol add-call <handle> <NVDA|ETH> <up|down> <days> <x-post-link> "<call text>"
  pnpm --filter @elysia/worker kol import <file.csv>   (bulk import; columns: handle,display_name,asset,direction,days,source_url,text)
  pnpm --filter @elysia/worker kol score        (score calls that have matured)
Prices come from the Chainlink oracle (ORACLE_RPC_URL must be set explicitly; there is no default RPC).`

const url = process.env.DATABASE_URL
if (!url) {
  console.error('DATABASE_URL is not set')
  process.exit(1)
}
const [cmd, ...a] = process.argv.slice(2)
const { db, client } = createDb(url)
// No default RPC: oracle commands fail before any RPC connection when ORACLE_RPC_URL is not set.
function oracleReader() {
  const rpc = process.env.ORACLE_RPC_URL
  if (!rpc) throw new Error('ORACLE_RPC_URL is not set. Set it explicitly to the oracle RPC URL before running this command.')
  return createFeedReader(rpc)
}

try {
  switch (cmd) {
    case 'add-kol': {
      if (!a[0] || !a[1]) throw new Error(USAGE)
      const k = await addKol(db, a[0], a[1])
      console.log(k ? `KOL @${k.handle} ditambahkan` : 'KOL already exists')
      break
    }
    case 'add-call': {
      const [handle, sym, dir, days, link, ...text] = a
      const asset = MAINNET_ORACLE_ASSETS.find((x) => x.symbol === sym?.toUpperCase())
      if (!handle || !asset || (dir !== 'up' && dir !== 'down') || !days || !link || text.length === 0) throw new Error(USAGE)
      const c = await addCall(db, oracleReader(), { handle, asset, direction: dir, horizonDays: Number(days), sourceUrl: link, text: text.join(' ') })
      console.log(`call #${c.id} recorded; start price ${c.startPrice} (${c.priceDecimals} decimals); matures ${c.maturesAt.toISOString()}`)
      break
    }
    case 'import': {
      if (!a[0]) throw new Error(USAGE)
      const r = await importKolCsv(db, oracleReader(), MAINNET_ORACLE_ASSETS, readFileSync(a[0], 'utf8'))
      console.log(`new KOLs: ${r.kols}, calls recorded: ${r.calls}, failed rows: ${r.errors.length}`)
      for (const e of r.errors) console.log(`  row ${e.line}: ${e.message}`)
      if (r.errors.length > 0) process.exitCode = 1
      break
    }
    case 'score': {
      const r = await scoreDueKolCalls(db, oracleReader(), MAINNET_ORACLE_ASSETS)
      console.log(`scored: ${r.scored}, skipped: ${r.skipped}`)
      break
    }
    default:
      console.log(USAGE)
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : e)
  process.exitCode = 1
} finally {
  await client.end()
}

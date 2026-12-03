import { createHash, randomBytes } from 'node:crypto'
import { createDb, apiKeys } from '@elysia/db'

// Creates a Signals API key. The plain key is printed once here; the database stores its SHA-256 hash.
// Usage: DATABASE_URL=... pnpm --filter @elysia/api keys:create "customer name"
const label = process.argv[2]
const url = process.env.DATABASE_URL
if (!label || !url) throw new Error('Usage: DATABASE_URL=... pnpm --filter @elysia/api keys:create "<label>"')

const key = `elysia_${randomBytes(24).toString('hex')}`
const { db, client } = createDb(url)
await db.insert(apiKeys).values({ keyHash: createHash('sha256').update(key).digest('hex'), label })
await client.end()
console.log(`Key for "${label}" (save it now, it cannot be shown again):\n${key}`)

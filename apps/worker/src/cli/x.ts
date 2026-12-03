import { XApiError, verifyCredentials } from '../x'

const USAGE = `X CLI. Posts nothing.
  pnpm --filter @elysia/worker x:verify   (check the four X keys; reads the account that owns the token)
Needs X_API_KEY, X_API_SECRET, X_ACCESS_TOKEN, X_ACCESS_SECRET in the environment.`

const [cmd] = process.argv.slice(2)
if (cmd !== 'verify') {
  console.error(USAGE)
  process.exit(1)
}

const { X_API_KEY, X_API_SECRET, X_ACCESS_TOKEN, X_ACCESS_SECRET, X_EXPECT_USERNAME } = process.env
const missing = ['X_API_KEY', 'X_API_SECRET', 'X_ACCESS_TOKEN', 'X_ACCESS_SECRET'].filter((k) => !process.env[k])
if (missing.length > 0) {
  console.error(`Not set: ${missing.join(', ')}`)
  process.exit(1)
}

try {
  const me = await verifyCredentials({ apiKey: X_API_KEY!, apiSecret: X_API_SECRET!, accessToken: X_ACCESS_TOKEN!, accessSecret: X_ACCESS_SECRET! })
  console.log(`Keys valid. Account: @${me.username} (id ${me.id})`)
  if (X_EXPECT_USERNAME && X_EXPECT_USERNAME.replace(/^@/, '').toLowerCase() !== me.username.toLowerCase()) {
    console.error(`Warning: expected account @${X_EXPECT_USERNAME.replace(/^@/, '')}, but the token belongs to @${me.username}.`)
    process.exit(2)
  }
} catch (err) {
  console.error(err instanceof XApiError ? `Failed: ${err.message}` : 'Failed to check the keys')
  process.exit(1)
}

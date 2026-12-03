import { createDb } from '@elysia/db'
import { llmFromEnv } from '../llm'
import { answerMention } from '../mention'
import { SponsoredError, createSponsoredPost } from '../sponsored'

const USAGE = `Elysia content CLI (output always enters the approval queue, dry mode; review with "review")
  pnpm --filter @elysia/worker content sponsored "<client name>" <token-address> "<payment-proof>"
  pnpm --filter @elysia/worker content mention <x-post-id> "<mention text>"
Needs DATABASE_URL, LLM_API_KEY, LLM_BASE_URL.`

const url = process.env.DATABASE_URL
if (!url) {
  console.error('DATABASE_URL is not set')
  process.exit(1)
}
const llm = llmFromEnv(process.env)
if (!llm) {
  console.error('LLM_API_KEY and LLM_BASE_URL are required: no content is created without a real LLM.')
  process.exit(1)
}

const [cmd, ...a] = process.argv.slice(2)
const { db, client } = createDb(url)

try {
  switch (cmd) {
    case 'sponsored': {
      if (!a[0] || !a[1] || !a[2]) throw new Error(USAGE)
      const r = await createSponsoredPost({ db, llm, mode: 'dry' }, { client: a[0], token: a[1], paymentRef: a[2] })
      console.log(`Sponsored content #${r.reportId} -> post #${r.postId} (${r.status}). ${r.status === 'rejected' ? 'Blocked by RiskGuard; see riskguard_log.' : 'Review: review show ' + r.postId}`)
      break
    }
    case 'mention': {
      if (!a[0] || !a[1]) throw new Error(USAGE)
      const r = await answerMention({ db, llm, mode: 'dry' }, { id: a[0], text: a[1] })
      if (r.kind === 'ignored') console.log(`Ignored: ${r.reason === 'no_address' ? 'no contract address in the mention' : 'this mention was already answered'}`)
      else console.log(`Reply -> post #${r.postId} (${r.status})${r.unknown ? ' [answer "we do not know"]' : ''}. Review: review show ${r.postId}`)
      break
    }
    default:
      console.log(USAGE)
  }
} catch (e) {
  console.error(e instanceof SponsoredError ? `Rejected: ${e.message}` : e instanceof Error ? e.message : e)
  process.exitCode = 1
} finally {
  await client.end()
}

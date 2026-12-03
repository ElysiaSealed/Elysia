import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createPublicClient, createTestClient, createWalletClient, defineChain, getAddress, http, type Address, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { costLog, postQueue, proAlerts, predictions, riskguardLog } from '@elysia/db'
import { elysiaLedgerAbi } from '@elysia/contracts-abi'
import { candleTimes, DIRECTION } from '@elysia/shared'
import type { CandleSource } from '../src/candles'
import { approvePost } from '../src/queue'
import { createLedgerClient } from '../src/ledger'
import { MockLlm } from '../src/llm'
import {
  NoDataError,
  PREDICTION_HORIZON_SECONDS,
  REVEAL_DELAY_SECONDS,
  commitPrediction,
  draftPrediction,
  generatePredictionDraft,
  publishDue,
  queuePredictionPost,
  revealMatured,
  type CycleDeps,
} from '../src/cycle'
import { testDb } from './test-db'

// Default Anvil account keys: well-known public test keys, not project secrets.
const OWNER_KEY: Hex = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'
const AGENT_KEY: Hex = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d'
const ENC_KEY = '11'.repeat(32)
const PORT = 18545
const RPC = `http://127.0.0.1:${PORT}`
const ASSET: Address = '0x00000000000000000000000000000000000ae1da'
const NFA = 'Not financial advice.'

const { db, client, configured } = testDb()

let dbUp = !configured
if (configured) try {
  await client`select 1`
  dbUp = true
} catch {
  console.warn('Test Postgres unavailable: cycle tests skipped')
}

const exe = process.platform === 'win32' ? '.exe' : ''
const anvilBin = process.env.ANVIL_BIN ?? join(homedir(), '.foundry', 'bin', `anvil${exe}`)
const outDir = fileURLToPath(new URL('../../../contracts/out/', import.meta.url))
const ledgerArtifact = join(outDir, 'ElysiaLedger.sol', 'ElysiaLedger.json')
const chainReady = existsSync(anvilBin) && existsSync(ledgerArtifact)
if (!chainReady) console.warn('anvil or the forge artifact (contracts/out) is missing: on-chain tests skipped')

function readArtifact(path: string) {
  const a = JSON.parse(readFileSync(path, 'utf8'))
  return { abi: a.abi, bytecode: a.bytecode.object as Hex }
}

async function clean() {
  await db.delete(proAlerts)
  await db.delete(postQueue)
  await db.delete(riskguardLog)
  await db.delete(predictions)
  await db.delete(costLog)
}

describe.skipIf(!dbUp)('LLM -> prediction draft', () => {
  beforeEach(clean)
  afterAll(async () => {
    if (!chainReady) await client.end()
  })

  const candidates = [{ symbol: 'HYPE', asset: ASSET, oraclePrice: '$63.72' }]
  const good = JSON.stringify({ symbol: 'HYPE', direction: 'up', text: `My call for HYPE over the next 24 hours: up. ${NFA}` })

  it('takes the asset from the data and records the LLM cost', async () => {
    const llm = new MockLlm(() => good)
    const d = await generatePredictionDraft(llm, db, candidates)
    expect(d.asset).toBe(ASSET)
    expect(d.direction).toBe(DIRECTION.UP)
    expect(d.facts).toContain('24')
    expect(llm.calls[0]?.tier).toBe('small')
    expect(llm.calls[0]?.json).toBe(true)
    expect(await db.select().from(costLog)).toHaveLength(1)
  })

  it('retries invalid JSON, then succeeds', async () => {
    const llm = new MockLlm((_r, i) => (i < 2 ? 'not json' : good))
    const d = await generatePredictionDraft(llm, db, candidates)
    expect(d.direction).toBe(DIRECTION.UP)
    expect(llm.calls).toHaveLength(3)
  })

  it('fails when retries are used up', async () => {
    const llm = new MockLlm(() => '{"symbol": 1}')
    await expect(generatePredictionDraft(llm, db, candidates)).rejects.toThrow()
  })

  it('rejects a symbol outside the data (hallucination)', async () => {
    const llm = new MockLlm(() => JSON.stringify({ symbol: 'TSLA', direction: 'down', text: `TSLA goes down over 24 hours. ${NFA}` }))
    await expect(generatePredictionDraft(llm, db, candidates)).rejects.toThrow(/outside the data/)
  })

  it('no price data: no prediction and the LLM is not called', async () => {
    const llm = new MockLlm(() => good)
    await expect(generatePredictionDraft(llm, db, [])).rejects.toThrow(NoDataError)
    expect(llm.calls).toHaveLength(0)
  })
})

describe.skipIf(!dbUp || !chainReady)('full prediction cycle (Anvil + Postgres)', () => {
  let anvil: ChildProcess
  let deps: CycleDeps
  let ledgerAddress: Address
  const chain = defineChain({
    id: 31337,
    name: 'anvil',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [RPC] } },
  })
  const pub = createPublicClient({ chain, transport: http(RPC) })
  const testClient = createTestClient({ chain, mode: 'anvil', transport: http(RPC) })

  // Fake price source: the test sets the open of each candle it needs.
  const prices = new Map<bigint, bigint>()
  const candles: CandleSource = {
    open: async (startSec) => {
      const p = prices.get(startSec)
      if (p === undefined) throw new Error(`no HYPE 1h candle starts at ${startSec}`)
      return p
    },
  }

  async function passTime(seconds: number) {
    await testClient.increaseTime({ seconds })
    await testClient.mine({ blocks: 1 })
  }

  /** Move chain time past the end candle of prediction `id` and set both candle opens. */
  async function mature(id: number, start: bigint, end: bigint) {
    const [row] = await db.select().from(predictions).where(eq(predictions.id, id))
    const t = candleTimes(BigInt(row!.committedAt!.getTime() / 1000), PREDICTION_HORIZON_SECONDS)
    expect(row!.maturesAt!.getTime()).toBe(Number(t.endAt) * 1000)
    prices.set(t.startAt, start)
    prices.set(t.endAt, end)
    await passTime(Number(t.endAt - (await deps.ledger.chainTime())) + REVEAL_DELAY_SECONDS + 5)
    return t
  }

  beforeAll(async () => {
    anvil = spawn(anvilBin, ['--port', String(PORT), '--silent'], { stdio: 'ignore' })
    for (let i = 0; i < 50; i++) {
      try {
        await pub.getChainId()
        break
      } catch {
        await new Promise((r) => setTimeout(r, 200))
      }
    }

    const ownerAccount = privateKeyToAccount(OWNER_KEY)
    const owner = createWalletClient({ account: ownerAccount, chain, transport: http(RPC) })
    const art = readArtifact(ledgerArtifact)
    const tx = await owner.deployContract({
      abi: art.abi,
      bytecode: art.bytecode,
      args: [ownerAccount.address, privateKeyToAccount(AGENT_KEY).address, ASSET],
      account: ownerAccount,
      chain,
    })
    ledgerAddress = (await pub.waitForTransactionReceipt({ hash: tx })).contractAddress!

    deps = {
      db,
      candles,
      encKey: ENC_KEY,
      mode: 'dry',
      ledger: createLedgerClient({ rpcUrl: RPC, chainId: 31337, ledgerAddress, agentPrivateKey: AGENT_KEY }),
    }
  }, 60_000)

  beforeEach(async () => {
    prices.clear()
    await clean()
  })
  afterAll(async () => {
    anvil?.kill()
    await client.end()
  })

  const TEXT = `My call for HYPE over the next 24 hours: up. ${NFA}`
  const usd = (n: bigint) => n * 10n ** 8n

  it('candle times in TypeScript match the contract', async () => {
    for (const [at, horizon] of [[7199n, 3600], [7200n, 86_400], [1_796_266_801n, 86_400]] as const) {
      const [startAt, endAt] = await pub.readContract({ address: ledgerAddress, abi: elysiaLedgerAbi, functionName: 'candleTimes', args: [at, horizon] })
      expect(candleTimes(at, horizon)).toEqual({ startAt, endAt })
    }
    expect(await deps.ledger.asset()).toBe(getAddress(ASSET))
  })

  it('commit -> queue -> dry post -> reveal -> score from the candle prices', async () => {
    const { id, hash } = await draftPrediction(deps, { text: TEXT, asset: ASSET, direction: DIRECTION.UP })
    let [row] = await db.select().from(predictions)
    expect(row?.status).toBe('draft')
    expect(row?.preimageEncrypted).not.toContain(TEXT)

    // no post may be queued before the commit is confirmed
    await expect(queuePredictionPost(deps, id)).rejects.toThrow()

    await commitPrediction(deps, id)
    ;[row] = await db.select().from(predictions)
    expect(row?.status).toBe('committed')
    expect(row?.hash).toBe(hash)
    expect(row?.commitTxHash).toMatch(/^0x[0-9a-f]{64}$/)
    expect(row?.ledgerId).toBe(0)

    const queued = await queuePredictionPost(deps, id)
    expect(queued.status).toBe('pending_approval')
    expect(await publishDue(deps, new Date(Date.now() + 3_600_000))).toEqual([])
    await approvePost(db, queued.id)
    expect(await publishDue(deps, new Date(Date.now() + 14 * 60_000))).toEqual([])
    expect(await publishDue(deps, new Date(Date.now() + 16 * 60_000))).toEqual([queued.id])
    ;[row] = await db.select().from(predictions)
    expect(row?.status).toBe('posted')

    // not matured: nothing to reveal
    expect(await revealMatured(deps)).toEqual([])

    await mature(id, usd(100n), usd(110n))
    expect(await revealMatured(deps)).toEqual([id])
    ;[row] = await db.select().from(predictions)
    expect(row?.status).toBe('revealed')
    expect(row?.won).toBe(true)
    expect(row?.returnBps).toBe(1000)
    expect(row?.startPrice).toBe(usd(100n).toString())
    expect(row?.endPrice).toBe(usd(110n).toString())
    expect(row?.revealTxHash).toMatch(/^0x[0-9a-f]{64}$/)

    // never revealed twice
    expect(await revealMatured(deps)).toEqual([])
  }, 60_000)

  it('a wrong direction is scored as a loss', async () => {
    const { id } = await draftPrediction(deps, { text: TEXT, asset: ASSET, direction: DIRECTION.UP })
    await commitPrediction(deps, id)
    await mature(id, usd(200n), usd(180n))
    expect(await revealMatured(deps)).toEqual([id])
    const [row] = await db.select().from(predictions)
    expect(row?.won).toBe(false)
    expect(row?.returnBps).toBe(-1000)
  }, 60_000)

  const nonce = () => pub.getTransactionCount({ address: deps.ledger.agentAddress })

  it('a commit and a reveal that landed without being recorded are read back from the chain, not sent again', async () => {
    const { id, hash } = await draftPrediction(deps, { text: TEXT, asset: ASSET, direction: DIRECTION.UP })
    expect(await deps.ledger.findCommit(hash)).toBeNull()
    const sent = await deps.ledger.commit(hash, PREDICTION_HORIZON_SECONDS) // the database never hears of it
    let before = await nonce()
    await commitPrediction(deps, id)
    expect(await nonce()).toBe(before)
    let [row] = await db.select().from(predictions)
    expect(row).toMatchObject({ status: 'committed', ledgerId: sent.ledgerId, commitTxHash: sent.txHash })

    expect(await deps.ledger.findReveal(sent.ledgerId)).toBeNull()
    await mature(id, usd(100n), usd(110n))
    expect(await revealMatured(deps)).toEqual([id])
    ;[row] = await db.select().from(predictions)
    const revealTx = row!.revealTxHash
    await db.update(predictions).set({ status: 'posted', revealTxHash: null, won: null, returnBps: null }).where(eq(predictions.id, id))
    before = await nonce()
    expect(await revealMatured(deps)).toEqual([id])
    expect(await nonce()).toBe(before)
    ;[row] = await db.select().from(predictions)
    expect(row).toMatchObject({ status: 'revealed', revealTxHash: revealTx, won: true, returnBps: 1000, startPrice: usd(100n).toString() })
  }, 60_000)

  it('a missing candle sends nothing and is retried later', async () => {
    const { id } = await draftPrediction(deps, { text: TEXT, asset: ASSET, direction: DIRECTION.UP })
    await commitPrediction(deps, id)
    const t = await mature(id, usd(100n), usd(101n))
    prices.delete(t.endAt)
    const nonce = await pub.getTransactionCount({ address: deps.ledger.agentAddress })
    expect(await revealMatured(deps)).toEqual([])
    expect(await pub.getTransactionCount({ address: deps.ledger.agentAddress })).toBe(nonce)
    prices.set(t.endAt, usd(101n))
    expect(await revealMatured(deps)).toEqual([id])
  }, 60_000)

  it('a reveal the contract would refuse is never sent and its error does not leak the text or salt', async () => {
    const { id } = await draftPrediction(deps, { text: TEXT, asset: ASSET, direction: DIRECTION.UP })
    await commitPrediction(deps, id)
    const [row] = await db.select().from(predictions)
    const salt: Hex = `0x${'ab'.repeat(32)}`
    const nonce = await pub.getTransactionCount({ address: deps.ledger.agentAddress })
    const error = await deps.ledger
      .reveal({ ledgerId: row!.ledgerId!, text: TEXT, direction: DIRECTION.UP, salt, startPrice: usd(1n), endPrice: usd(2n) })
      .then(() => null, (e: Error) => e)
    // Wrong salt: the contract answers HashMismatch. The message holds the revert name only.
    expect(error?.message).toBe('reveal not sent: HashMismatch')
    expect(await pub.getTransactionCount({ address: deps.ledger.agentAddress })).toBe(nonce)
  }, 60_000)

  it('after the reveal window the prediction stays unrevealed', async () => {
    const { id } = await draftPrediction(deps, { text: TEXT, asset: ASSET, direction: DIRECTION.UP })
    await commitPrediction(deps, id)
    await mature(id, usd(100n), usd(110n))
    await passTime(7 * 24 * 3600)
    expect(await revealMatured(deps)).toEqual([])
  }, 60_000)

  it('text that breaks RiskGuard is never approved even though it is committed', async () => {
    const { id } = await draftPrediction(deps, { text: 'HYPE is sure to go up this week', asset: ASSET, direction: DIRECTION.UP })
    await commitPrediction(deps, id)
    const queued = await queuePredictionPost(deps, id)
    expect(queued.status).toBe('rejected')
    await expect(approvePost(db, queued.id)).rejects.toThrow()
  }, 60_000)
})

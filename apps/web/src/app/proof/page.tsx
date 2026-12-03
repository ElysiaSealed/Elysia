import type { Metadata } from 'next'
import { Empty, PageShell } from '@/components/pages/PageShell'
import { PredictionRow } from '@/components/pages/PredictionRow'
import { api, safe } from '@/lib/api'
import { fmtUtc, horizonLabel } from '@/lib/format'
import { LEDGER_ADDRESS, LEDGER_URL } from '@/lib/site'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Proof of Intelligence · ELYSIA', alternates: { canonical: '/proof' } }

export default async function ProofPage() {
  const proof = await safe(api().getProof())
  return (
    <PageShell
      label="Proof of Intelligence"
      title="Every call,"
      dim="on-chain and scored."
      intro="Each prediction is hashed and committed on-chain before it is posted, then scored on-chain when it is revealed. The commits cannot be edited or deleted."
    >
      {!proof ? (
        <Empty title="Data unavailable">The record could not be loaded right now. Try again in a moment.</Empty>
      ) : (
        <>
          <div className="pg-grid">
            <div className="card pg-stat">
              <span className="n up">{proof.formatted.winRate ?? 'n/a'}</span>
              <span className="t">Public win rate</span>
            </div>
            <div className="card pg-stat">
              <span className="n">{proof.formatted.avgReturn ?? 'n/a'}</span>
              <span className="t">Avg return per call</span>
            </div>
            <div className="card pg-stat">
              <span className="n">{proof.stats.scored}</span>
              <span className="t">Calls scored</span>
            </div>
            <div className="card pg-stat">
              <span className="n">{proof.stats.pending}</span>
              <span className="t">Pending</span>
            </div>
            <div className="card pg-stat">
              <span className="n">{proof.stats.committed}</span>
              <span className="t">Calls committed</span>
            </div>
            <div className="card pg-stat">
              <span className="n">{proof.stats.expired}</span>
              <span className="t">Never revealed</span>
            </div>
          </div>

          {proof.current ? (
            <div className="card pg-card">
              <span className="label" style={{ marginBottom: 0 }}>
                Prediction of the Day · {horizonLabel(proof.current.prediction.horizonDays)}
              </span>
              <h3>Committed on-chain, not yet revealed there</h3>
              <div className="pg-hash">{proof.current.prediction.hash}</div>
              <div className="pg-kv">
                <div>
                  <span className="k">Committed</span>
                  <span className="v">{fmtUtc(proof.current.prediction.committedAt)}</span>
                </div>
                <div>
                  <span className="k">Reveal and score</span>
                  <span className="v">{fmtUtc(proof.current.prediction.maturesAt)}</span>
                </div>
                <div>
                  <span className="k">Commit transaction</span>
                  <a className="v pg-link" href={proof.current.prediction.commitTxUrl} target="_blank" rel="noopener">
                    View on the explorer
                  </a>
                </div>
              </div>
            </div>
          ) : null}

          <div className="label">Recent calls</div>
          {proof.recent.length === 0 ? (
            <Empty title="No calls yet">
              The first Prediction of the Day appears here once it is committed. The win rate is published after the first call is scored.
            </Empty>
          ) : (
            <div className="pg-list">
              {proof.recent.map((p) => (
                <PredictionRow key={p.id} p={p} />
              ))}
            </div>
          )}
          <p className="pg-note" style={{ marginTop: 22 }}>
            Scored by the contract’s fixed rule from Hyperliquid HYPE candle prices that ELYSIA submits at reveal. The contract does not verify those prices; anyone can re-check them. Calls can be wrong. Nothing here is financial advice.
          </p>
          <p className="pg-note" style={{ marginTop: 14, wordBreak: 'break-all' }}>
            ElysiaLedger contract (not the token):{' '}
            <a className="pg-link" href={LEDGER_URL} target="_blank" rel="noopener">
              {LEDGER_ADDRESS}
            </a>
          </p>
        </>
      )}
    </PageShell>
  )
}

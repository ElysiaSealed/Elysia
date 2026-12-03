import type { Metadata } from 'next'
import { ContractPill } from '@/components/landing/ContractPill'
import { Empty, PageShell } from '@/components/pages/PageShell'
import { api, safe } from '@/lib/api'
import { fmtTokens, fmtUtc, shortHash } from '@/lib/format'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Burn tracker · ELYSIA', alternates: { canonical: '/burn' } }

export default async function BurnPage() {
  const data = await safe(api().getBurn())
  return (
    <PageShell
      label="Burn tracker"
      title="Burn tracker,"
      dim="read from the chain."
      intro="ELYSIA tokens sent to a burn address on Elysium by the wallet that deployed the token. Counting starts when tracking is switched on, so earlier burns are not included."
      afterLabel={<ContractPill />}
    >
      {!data ? (
        <Empty title="Data unavailable">The burn record could not be loaded right now. Try again in a moment.</Empty>
      ) : data.burns.length === 0 ? (
        <Empty title="No burns recorded yet">A burn shows up here after it is confirmed on-chain and indexed.</Empty>
      ) : (
        <>
          <div className="pg-grid">
            <div className="card pg-stat">
              <span className="n up">{fmtTokens(data.totalBurned.formatted)}</span>
              <span className="t">Total ELYSIA burned</span>
            </div>
          </div>

          <div className="label">Recent burns</div>
          <div className="pg-list">
            {data.burns.map((b, i) => (
              // One transaction can hold several burns, so the hash alone is not a unique key.
              <a key={`${b.txHash}-${i}`} className="pg-row launch" href={b.txUrl} target="_blank" rel="noopener">
                <div className="main">
                  <b>{fmtTokens(b.amount.formatted)} ELYSIA</b>
                </div>
                <div className="cell">
                  <span className="k">Time</span>
                  <span className="mono-v">{fmtUtc(b.at)}</span>
                </div>
                <div className="cell">
                  <span className="k">Transaction</span>
                  <span className="mono-v">{shortHash(b.txHash)}</span>
                </div>
              </a>
            ))}
          </div>
        </>
      )}
    </PageShell>
  )
}

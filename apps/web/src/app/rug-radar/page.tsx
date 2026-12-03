import type { Metadata } from 'next'
import { AutoRefresh } from '@/components/pages/AutoRefresh'
import { Empty, PageShell } from '@/components/pages/PageShell'
import { api, safe } from '@/lib/api'
import { bpsText, fmtAge } from '@/lib/format'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Rug radar · ELYSIA', alternates: { canonical: '/rug-radar' } }

export default async function RugRadarPage() {
  const radar = await safe(api().getRugRadar())
  return (
    <PageShell
      label="Rug radar"
      title="New launches,"
      dim="read from the chain."
      intro="New pools from the Montra, Ascend and Eleos launchpads on Elysium. Holder and risk data are not available yet, so a listing says nothing about how safe a token is."
    >
      <AutoRefresh seconds={15} />
      {!radar ? (
        <Empty title="Data unavailable">The radar could not be loaded right now. Try again in a moment.</Empty>
      ) : radar.items.length === 0 ? (
        <Empty title="No launches indexed yet">New launches show up here within seconds of appearing on-chain.</Empty>
      ) : (
        <>
          <div className="label">
            <span className="pg-live">Live · {radar.items.length} recent launches</span>
          </div>
          <div className="pg-list">
            {radar.items.map((t) => (
              <a key={t.token} className={t.riskDataAvailable ? 'pg-row' : 'pg-row launch'} href={t.explorerUrl} target="_blank" rel="noopener">
                <div className="main">
                  <b>{t.symbol ?? 'Unknown'}</b>
                  <span>{t.name ?? t.token}</span>
                </div>
                <div className="cell">
                  <span className="k">Age</span>
                  <span className="mono-v">{fmtAge(t.ageSeconds)}</span>
                </div>
                {t.launchpad ? (
                  <div className="cell">
                    <span className="k">Launchpad</span>
                    <span className="mono-v">{t.launchpad}</span>
                  </div>
                ) : null}
                {/* Launchpad rows are not analyzed, so their tax and holder cells would always be n/a. */}
                {t.riskDataAvailable ? (
                  <>
                    <div className="cell">
                      <span className="k">Creator tax</span>
                      <span className="mono-v">{bpsText(t.creatorTaxBps)}</span>
                    </div>
                    <div className="cell">
                      <span className="k">Top holder</span>
                      <span className="mono-v">{bpsText(t.topHolderShareBps)}</span>
                    </div>
                  </>
                ) : null}
                <div className="pg-flags">
                  {t.graduated ? <span className="pg-flag ok">Graduated</span> : null}
                  {!t.riskDataAvailable ? (
                    <span className="pg-flag na">Risk data not available</span>
                  ) : t.redFlags.length === 0 ? (
                    <span className="pg-flag ok">No flags</span>
                  ) : (
                    t.redFlags.map((f) => (
                      <span key={f} className="pg-flag">
                        {f}
                      </span>
                    ))
                  )}
                </div>
              </a>
            ))}
          </div>
        </>
      )}
      <p className="pg-note" style={{ marginTop: 22 }}>
        {radar?.items.some((t) => t.riskDataAvailable) ? '“n/a” means the value is not known. ' : ''}
        A missing flag is not a clean result. Nothing here is financial advice.
      </p>
    </PageShell>
  )
}

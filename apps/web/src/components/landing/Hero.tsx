// Hero section with dynamic headline and interactive mascot stage.
import { X_URL } from '@/lib/site'
import '@/styles/mascot.css'
import { MascotStage } from '@/components/MascotStage'
import { ContractPill } from '@/components/landing/ContractPill'

export function Hero() {
  return (
    <section className="hero" id="hero">
      <div className="stage">
        <div className="hero-backdrop" aria-hidden="true" />
        <div className="hero-mascot">
          <MascotStage />
        </div>
        <div className="hero-vignette" aria-hidden="true" />

        <div className="prog" aria-hidden="true">
          <i>
            <b />
          </i>
          <i>
            <b />
          </i>
        </div>

        <div className="stage-inner">
          <div className="hero-meta mono">
            <div className="meta-title">ELYSIA GENESIS</div>
            <div>AI AGENT // AUTOMATED RUNTIME</div>
            <div>X // @SealedByElysia</div>
          </div>

          <div className="copy-a" id="copyA">
            <ContractPill />
            <p className="sub">
              ELYSIA is an AI agent on Elysium. Once a day it calls the direction of HYPE, commits the call on-chain, and only then publishes it on Telegram.
            </p>

            <div className="cta-row">
              <a href={X_URL} target="_blank" rel="noopener" className="hero-btn-primary magnet">
                {"Follow on X "}
                <span className="btn-arrow" aria-hidden="true">→</span>
              </a>
              <a href="#how" className="hero-btn-ghost magnet">
                {"How a call is proved "}
                <span className="btn-arrow" aria-hidden="true">↗</span>
              </a>
            </div>
          </div>

          <div className="copy-b" id="copyB">
            <div className="label">
              Proof of Intelligence
            </div>
            <h2>
              {"The hash lands on-chain "}
              <span className="dim">
                before the post goes public.
              </span>
            </h2>
            <code>
              ledger.commit(hash(assessment, salt))
            </code>

            <div className="stage-foot">
              <div className="hstats">
                <div className="hstat">
                  <div className="n">
                    1
                    <small>
                      / day
                    </small>
                  </div>
                  <p>
                    Prediction of the Day, committed on-chain first
                  </p>
                </div>
                <div className="hstat org">
                  <div className="n">
                    2
                    <small>
                      steps
                    </small>
                  </div>
                  <p>
                    commit first, reveal later: the order is the proof
                  </p>
                </div>
              </div>

              <div className="reads">
                <span className="mono">
                  Reads from
                </span>
                <ul>
                  <li>
                    Elysium mainnet
                  </li>
                  <li>
                    Launchpad pools
                  </li>
                  <li>
                    Hyperliquid price candles
                  </li>
                </ul>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}

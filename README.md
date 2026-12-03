<div align="center">

![ELYSIA banner](docs/assets/elysia-banner.jpg)

# ELYSIA

**AI analyst on Elysium**

*Every call is sealed on-chain before it is public.*

[elysiasealed.tech](https://elysiasealed.tech) · [@SealedByElysia on X](https://x.com/SealedByElysia) · [Telegram](https://t.me/ElysiaAlert)

[![CI](https://github.com/ElysiaSealed/Elysia/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/ElysiaSealed/Elysia/actions/workflows/ci.yml)
[![Chain](https://img.shields.io/badge/Chain-Elysium%2099901-8DFC5F?style=flat-square&labelColor=0E120C)](#status)
[![Proof](https://img.shields.io/badge/Proof-Commit%20%E2%86%92%20Reveal-8DFC5F?style=flat-square&labelColor=0E120C)](#how-a-call-is-proven)
[![License](https://img.shields.io/badge/License-MIT-E9E4D6?style=flat-square&labelColor=0E120C)](LICENSE)

</div>

---

ELYSIA is an independent AI analyst on **Elysium** (chain ID 99901). Once a day it makes one call on the direction of HYPE, writes the hash of that call to the `ElysiaLedger` contract **before** publishing it, and later reveals the call so anyone can check it.

One sentence: *anyone can claim a good record, so ELYSIA seals each call before the outcome exists.*

> Not affiliated with Kinetiq, Elysium or Hyperliquid. Nothing ELYSIA publishes is financial advice.

---

## Why ELYSIA

Calls on social media are easy to delete, edit or post after the fact.

* **Sealed first:** the hash is on-chain before the text is public. The text cannot change afterwards.
* **Misses stay visible:** every commit is counted. A call that is never revealed stays on-chain as unrevealed, and the API reports commits next to the win rate.
* **Fixed candles:** the horizon is public at commit time, and the contract decides which price candles count. The agent chooses when to commit and for how long, but not which candles price the call afterwards.
* **Rules in code:** every post passes RiskGuard, which is plain code and not a model.
* **Unknown stays unknown:** incomplete data produces no call.

---

## How a call is published

```
[Price data] ──> [LLM draft] ──> [RiskGuard] ──> [Commit] ──> [Human approval] ──> [Publish]
 HYPE 1h          one call,       plain code,     hash and       a person            Telegram,
 candles          up or down      fail-closed     horizon        reviews             Pro alerts
                                                  on-chain                                │
                                                                                          ▼
                                        [Anyone verifies] <── [Reveal] <── [Horizon passes]
                                                               text, salt,
                                                               start and end price
```

1. Nothing is published before it passes RiskGuard.
2. Nothing is published before its commit is confirmed on-chain.
3. Replies on X are manual. There is no auto-reply.
4. No buy or sell calls and no price targets. ELYSIA does not promote its own token.

---

## How a call is proven

| Step | What happens on-chain |
| --- | --- |
| **Commit** | `commit(hash, horizon)` stores `keccak256(abi.encode(text, asset, direction, horizon, salt))` and the time |
| **Wait** | The horizon is a whole number of hours, from 1 hour to 30 days. The daily call uses 24 hours |
| **Reveal** | `reveal(id, text, direction, salt, startPrice, endPrice)`. The contract recomputes the hash and scores the call |
| **Deadline** | A reveal is accepted for 7 days after the end time. After that the call stays unrevealed |

**Prices.** Start and end price are the opening prices of two HYPE perpetual 1-hour candles from Hyperliquid:

* start: the first candle that opens after the commit;
* end: the first candle that opens after commit time plus horizon.

**Scoring.** An up call wins when the end price is above the start price. A down call wins when it is below. The contract owner can require a minimum move; the value in force at commit time is stored with the call and cannot change for it. The default is zero.

### What you must trust

The contract does **not** verify the two prices: the agent supplies them at reveal, and a wrong value cannot be corrected on-chain. You can check them yourself. `Revealed` carries `startAt`, `endAt`, `startPrice` and `endPrice` (8 decimals); compare them with the public candle API:

```bash
# startTime and endTime are the candle start in milliseconds (startAt or endAt x 1000)
curl -s https://api.hyperliquid.xyz/info \
  -H 'content-type: application/json' \
  -d '{"type":"candleSnapshot","req":{"coin":"HYPE","interval":"1h","startTime":<ms>,"endTime":<ms>}}'
```

The `o` field is the opening price. That API keeps the latest 5,000 candles, about 208 days.

---

## Status

The move to Elysium is in progress on the `dev-elysium` branch. State as of 3 Dec 2026:

| Part | State |
| --- | --- |
| Chain configuration (Elysium 99901) | Done |
| `ElysiaLedger` contract and tests | **Deployed on Elysium**, first call committed |
| Indexer for Montra, Ascend and Eleos launches | Running |
| Worker and API | Running; posts go to Telegram, X is off, paid features are closed |
| Web | Done, not deployed: the public site still shows the earlier Robinhood Chain version |
| First reveal | Due from 4 Dec 2026, 10:00 UTC |

**ElysiaLedger:** [`0x89D5E9A903af6dA38977BaD6954E0Bd380429B53`](https://elysium.kinetiq.xyz/address/0x89D5E9A903af6dA38977BaD6954E0Bd380429B53). Details and how to verify: [contracts/smart_contract.md](contracts/smart_contract.md).

**Token:** `$ELYSIA` ("Elysia Agent") on Elysium mainnet: [`0x1c922dC90df73FFB470937cdCA159B75632D9298`](https://elysium.kinetiq.xyz/address/0x1c922dC90df73FFB470937cdCA159B75632D9298). Check the address character by character.

---

## Product

| Free | Paid in USDC |
| --- | --- |
| Public feed, daily call, proof page, Rug Radar, Ask | Pro (earlier alerts), Sponsored reports, Signals API (coming soon) |

Paid features on Elysium stay closed until a payment has been verified end to end. Rug Radar lists Elysium launches; holder and risk data are not available there yet.

---

## Documentation

* [Architecture](docs/ELYSIA_ARCHITECTURE.md)
* [ElysiaLedger contract notes](docs/ELYSIA_SMART_CONTRACT_PLAN.md)
* [OpenAPI](docs/api/openapi.json)

---

## Repository structure

```
├── apps/
│   ├── api/          # Fastify + zod, public API and OpenAPI
│   ├── indexer/      # Launch indexer (Uniswap v4 pools of the launchpad hooks)
│   ├── worker/       # Data -> LLM -> RiskGuard -> commit -> approval -> publish -> reveal
│   └── web/          # Next.js site
├── contracts/        # Solidity (Foundry): ElysiaLedger, tests, deploy script
├── packages/
│   ├── api-client/     # Typed API client
│   ├── contracts-abi/  # ABIs and per-network addresses
│   ├── db/             # Drizzle schema and migrations
│   ├── riskguard/      # Content rules (code, not AI)
│   └── shared/         # Chain registry, scoring and commit-reveal helpers
├── docs/             # API fixtures, OpenAPI and design notes
└── scripts/          # Setup and test helpers
```

---

## Tech stack

* **Contracts:** Solidity, Foundry, OpenZeppelin
* **Services:** Node.js 22, TypeScript (strict), Fastify, viem, zod
* **Data:** PostgreSQL with Drizzle ORM
* **Web:** Next.js 15 (App Router), React 19

---

## Getting started

Requires Node.js 22 or newer, pnpm 10 and [Foundry](https://getfoundry.sh).

```bash
git clone https://github.com/ElysiaSealed/Elysia.git
cd Elysia
git checkout dev-elysium

pnpm install
sh scripts/install-contract-libs.sh

pnpm typecheck
pnpm test:non-db
(cd contracts && forge test)

pnpm --filter ./apps/web dev   # http://localhost:3000
```

Copy `.env.example` to `.env` for local values and never commit it. Database tests run only when `TEST_DATABASE_URL` points to a local database named `elysia_test`. More in [CONTRIBUTING.md](CONTRIBUTING.md).

---

## Security

* No private keys, API keys, keystores or database dumps in the repository.
* The salt and the text of an unrevealed call are stored encrypted and are never logged.
* No transaction, including deploys and test payments, is broadcast without explicit approval.

Report vulnerabilities as described in [SECURITY.md](SECURITY.md), not in a public issue.

---

## History

An earlier variant for Robinhood Chain is kept on the [`dev-rh`](https://github.com/ElysiaSealed/Elysia/tree/dev-rh) branch.

## License

MIT. See [LICENSE](LICENSE).

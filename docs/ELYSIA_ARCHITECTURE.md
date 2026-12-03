# ELYSIA architecture (Elysium)

Describes the code on the `main` branch. The contract is deployed ([details](../contracts/smart_contract.md)), the API, indexer and worker run on Elysium, and the website is live at [elysiasealed.tech](https://elysiasealed.tech). See the [status table](../README.md#status).

## 1. Constraints

- One chain: **Elysium mainnet, chain ID 99901**, gas paid in HYPE. No bridge and no multichain.
- Payments are in USDC (`0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65`, 6 decimals).
- Three wallets with separate keys: Deployer (deploy and admin), Agent (commit and reveal), Treasury (receives USDC).
- No mainnet transaction without explicit approval.
- Public content is in English. Disclaimer: "Not affiliated with Kinetiq, Elysium or Hyperliquid."

Chain data and third-party addresses live in [`packages/shared/src/chains.ts`](../packages/shared/src/chains.ts), with their sources.

## 2. Components

```mermaid
flowchart LR
  HL[Hyperliquid 1h candles] --> W[Worker]
  PM[Launchpad pools on Elysium] --> IDX[Indexer]
  IDX --> DB[(Postgres)]
  DB --> W
  W --> LLM[LLM]
  LLM --> RG[RiskGuard: code]
  RG --> L[ElysiaLedger]
  RG --> Q[Human approval queue]
  Q --> TG[Telegram]
  Q --> X[X: dry unless switched to live]
  DB --> API[API]
  USDC[USDC transfer] -. verified on-chain .-> API
  API --> WEB[Web]
```

| Component | What it does |
|---|---|
| Contract (`contracts/`) | `ElysiaLedger`: commit, reveal and scoring. See the [contract notes](ELYSIA_SMART_CONTRACT_PLAN.md) |
| Indexer (`apps/indexer`) | Reads new Uniswap v4 pools opened by the Montra, Ascend and Eleos hooks, and token burns once a token or burn contract is configured |
| Worker (`apps/worker`) | Daily HYPE call, commit, approval queue, publishing, reveal, Telegram, Pro alerts, data retention |
| RiskGuard (`packages/riskguard`) | Content rules in code, fail-closed |
| API (`apps/api`) | Proof, predictions, Rug Radar, Ask, pricing, burn, leaderboard; paid: wallet login, Pro, alerts, Signals |
| Web (`apps/web`) | Landing page and the public pages |
| Database (`packages/db`) | Drizzle schema and migrations on PostgreSQL |

## 3. Daily call

1. The worker reads hourly HYPE candles from Hyperliquid. Missing data produces no call.
2. The LLM returns a direction. RiskGuard checks the text.
3. The worker commits `keccak256(abi.encode(text, asset, direction, horizon, salt))` with a 24-hour horizon.
4. After the commit is confirmed, the post waits for a person to approve it.
5. After the horizon, the worker reveals the call with the two candle opening prices, and the contract scores it. The reveal is simulated first.

The salt and the text of an unrevealed call are stored encrypted (`PREIMAGE_KEY`) and never logged.

## 4. Launch data and its limits

For each new launchpad pool the indexer stores the token, creator, name, symbol, launchpad and block. It does **not** collect trades, holders or tax for these tokens.

- Rug Radar marks them `riskDataAvailable: false`. An empty flag list means "not known", not "clean".
- Ask does not build an indexer report for them. It falls back to the limited report from external sources, or answers that it has no data.

The market snapshot, Stock Token summary, Pons report and pulse features read Robinhood Chain data and stay off on Elysium.

## 5. Paid features

- Prices come from the environment and are served by `GET /pricing`.
- Pro payments, and Ask payments if Ask is given a price, are USDC transfers to the Treasury, verified on-chain by the API.
- Paid features stay closed (`PAID_FEATURES_ENABLED=false`) until a payment has been verified end to end.

## 6. Failure behaviour

- Incomplete data: no call, or "unknown" in a report.
- RPC or LLM error: the job retries or skips; nothing unverified is published. One failing job does not stop the others, and reveals run first.
- A commit or reveal that was mined but not recorded is read back from the chain, not sent again.
- Database near its size limit: the indexer pauses ingestion.
- A call not revealed within 7 days after its end time stays unrevealed and is counted.

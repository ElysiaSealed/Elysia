# ELYSIA — Target Architecture (Robinhood Chain)

Status: final plan for the `dev-rh` branch (2026-11-13). Basis: developer direction, the code in the repository, and read-only verification against the mainnet RPC.

## 1. Binding constraints
- One chain: **Robinhood Chain mainnet, chain ID 4663**. No other chain, bridge, or multichain.
- Contracts are written fresh (`ElysiaLedger`, later the $ELYS token); no old address is reused. There is no BurnVault and no creator fee splitter.
- Three wallets: Deployer (deploy and admin), Agent (commit and reveal), Treasury (USDG recipient). Different private keys; there is no Keeper on mainnet.
- Mainnet: no deployment or transaction without explicit approval per action.
- Public content is in English; disclaimer "Not affiliated with Robinhood".

## 2. Components

```mermaid
flowchart LR
  subgraph Robinhood Chain 4663
    L[ElysiaLedger]
    CL[Chainlink feeds NVDA/ETH]
    PONS[Pons V2 + Uniswap v4]
    USDG[USDG]
    BURN[Burn contract from PM]
  end
  PONS --> IDX[Indexer]
  BURN --> IDX
  IDX --> DB[(Postgres - Supabase free)]
  CL --> W[Worker]
  DB --> W
  W --> LLM[LLM adapter]
  LLM --> RG[RiskGuard - code]
  RG --> C[Commit hash]
  C --> L
  C --> Q[Human approval queue]
  Q --> X[X dry/live]
  Q --> TG[Telegram bot]
  DB --> API[API Fastify]
  USDG -. payment .-> API
  API --> WEB[Web Next.js]
  L -. event .-> W
```

| Component | Contents | Notes |
|---|---|---|
| Contract | `ElysiaLedger` | Prediction commit/reveal; reads Chainlink feeds directly. See `ELYSIA_SMART_CONTRACT_PLAN.md` |
| Indexer (`apps/indexer`) | Pons V2 (launch, trade, graduation), holders, whales, burns | Burns are read from `BURN_CONTRACT_ADDRESS` (PM's CA); the event is waiting for the ABI |
| Worker (`apps/worker`) | Prediction of the Day, daily and Pons reports, pulse, mentions, Telegram, X | Xiaomi MiMo LLM (OpenAI compatible); uses a mock without a key |
| RiskGuard (`packages/riskguard`) | Code-based content rules, fail-closed | Blocks buy/sell, price targets, claims of Robinhood/Pons affiliation, mentions of $ELYS |
| API (`apps/api`) | proof, predictions, rug-radar, market, leaderboard, burn, ask, pricing; paid: auth (SIWE), pro, alerts, signals | Paid features are off until `PAID_FEATURES_ENABLED=true` |
| Web (`apps/web`) | Landing, Proof, Prediction of the Day, Rug radar, Ask, Burn, Leaderboard, Pro, Signals, Sponsored | Layout and color palette are unchanged |
| DB (`packages/db`) | Drizzle; migrations 0000–0012 | New Supabase project |

## 3. Pipeline and evidence integrity
AI → RiskGuard → confirmed commit → human approval queue → post. The hash `keccak256(abi.encode(string,address,uint8,uint32,bytes32))` is committed before publication; the salt and preimage are encrypted (`PREIMAGE_KEY`) and never logged; the tx hash is stored. X mode stays `dry` until explicit permission for `live`; replies are manual.

## 4. Paid features
- Prices live in env and are served by `GET /pricing` (15-second cache); the web reads that endpoint.
- Pro: USDG payment to Treasury, verified on-chain against the same price; wallet login session (SIWE); alert stream and Telegram.
- Signals API: API key (`x-api-key`) issued after payment arranged through contact, with a per-key rate limit.
- Sponsored: sold through contact; mandatory label, no recommendations, human review.
- USDG is likely a proxy (short code): contract administration sits with a third party.

## 5. Security boundaries
1. Narrow roles: Agent can only `commit`/`reveal`; contract owner = Deployer.
2. Private keys never go into the repository, the repository `.env`, logs, or chat. The Agent key is entered by a human in the dashboard.
3. RiskGuard is code-based; data comes only from the indexer and oracle; incomplete data means "unknown".
4. No source project resources, wallets, or credentials.
5. The public API is read-only except for paid endpoints; rate limits protect cost and egress.

## 6. Main risks
- **Chainlink oracle:** `ElysiaLedger` verifies the start and end rounds with `roundId ± 1`; on Chainlink proxy feeds, the round id contains the phase, so that rule is only valid within one phase. The feed heartbeat determines when a round after maturity becomes available. Must be reviewed before deployment (Phase C).
- **Mainnet:** a wrong asset or feed configuration cannot be undone without a new transaction.
- **Supabase free:** egress and size limits.
- **Third parties:** the USDG proxy and Pons V2 can change.
- **Legal:** paid features and the token need review before they open.

## 7. Verification
Checked against `contracts/src/ElysiaLedger.sol`, `packages/shared/src/chains.ts`, `apps/api/src/app.ts` and `server.ts`, `apps/worker/src/main.ts`, `packages/db/src/schema.ts`, plus read-only checks against `https://rpc.mainnet.chain.robinhood.com`.

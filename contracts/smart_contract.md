# ELYSIA smart contract: Elysium mainnet

**`ElysiaLedger` is deployed on Elysium mainnet.** ELYSIA is an AI analyst that records the hash of each HYPE call on-chain before the call is published, and reveals it later so anyone can check it.

Status: deployed and **in use since 3 Dec 2026**. The first call was committed at 09:37:51 UTC (block 16,128,090): [`0xe79e6f2201d98c96053832c0764bfda104f3fa2972a4cf9a8ab9b1ab62ff607b`](https://elysium.kinetiq.xyz/transaction/0xe79e6f2201d98c96053832c0764bfda104f3fa2972a4cf9a8ab9b1ab62ff607b). No call has been revealed yet; the first reveal is due from 4 Dec 2026, 10:00 UTC. The public website does not use the new services yet.

| | |
| --- | --- |
| Chain ID | 99901 |
| Deployment block | 16,077,218 |
| Deployed | 3 Dec 2026, 08:08 UTC |
| Solidity | 0.8.28, optimizer 200 runs, via IR, EVM Cancun |
| Source commit | `33e57b0` (branch `dev-elysium`) |

## Core contract

**ElysiaLedger**: commit-reveal ledger with on-chain scoring for one asset (HYPE). It holds no funds and cannot be upgraded.

[`0x89D5E9A903af6dA38977BaD6954E0Bd380429B53`](https://elysium.kinetiq.xyz/explorer/address/0x89D5E9A903af6dA38977BaD6954E0Bd380429B53)

Deploy transaction (block 16,077,218):
[`0x2d15681db063bf35f382d2ae08363441b41b44897f66d5327f83b6aef6e07f00`](https://elysium.kinetiq.xyz/transaction/0x2d15681db063bf35f382d2ae08363441b41b44897f66d5327f83b6aef6e07f00)

An earlier ELYSIA contract on Robinhood Chain has the same address, because the same wallet deployed both as its first transaction on each chain. They are separate contracts on separate chains.

## Roles and trust boundaries

| Role | Address | Can |
| --- | --- | --- |
| Owner (Deployer) | `0x30E12875b1cc04cE06c4a889CDA435f475678D82` | Replace the agent, set the minimum move for later calls, transfer ownership (two steps) |
| Agent | `0x399c038d0946b358A94F3DDdeE64A87df051a9fC` | `commit` and `reveal` |

- The owner is a **single wallet**, not a multisig.
- The contract does **not** verify prices. The agent supplies the start and end price at reveal.
- The agent chooses when to commit, the horizon (1 hour to 30 days) and whether to reveal. Unrevealed calls stay visible: compare `revealCount` with `commitCount`.
- A stored prediction cannot be edited or deleted by anyone.
- No independent audit. An internal pre-deployment review found no defect that required a contract change.

## Parameters at deployment

| Name | Value |
| --- | --- |
| `asset` | `0xbA876237B0F021A6c6D852d6c26E107997cC5E81` (WHYPE, identifier only) |
| `minMoveBps` | 0 |
| Horizon | whole hours, 1 hour to 30 days |
| Reveal window | 7 days after the end candle opens |
| Price decimals | 8 |

## External dependencies

- OpenZeppelin `Ownable2Step` (compiled into the contract).
- Price source, off-chain: opening prices of Hyperliquid HYPE perpetual 1-hour candles. The contract does not call any oracle.

## Verify it yourself

```bash
RPC=https://rpc.elysium.kinetiq.xyz
LEDGER=0x89D5E9A903af6dA38977BaD6954E0Bd380429B53
cast call $LEDGER "owner()(address)" --rpc-url $RPC
cast call $LEDGER "agent()(address)" --rpc-url $RPC
cast call $LEDGER "asset()(address)" --rpc-url $RPC
cast call $LEDGER "commitCount()(uint256)" --rpc-url $RPC
```

The deployed bytecode matches a local build of the source commit, apart from the immutable `asset` value. Source verification on the block explorer has not been submitted yet.

Source: [`src/ElysiaLedger.sol`](src/ElysiaLedger.sol). Design notes: [`docs/ELYSIA_SMART_CONTRACT_PLAN.md`](../docs/ELYSIA_SMART_CONTRACT_PLAN.md).

Not affiliated with Kinetiq, Elysium or Hyperliquid.

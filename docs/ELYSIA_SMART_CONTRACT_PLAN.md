# ElysiaLedger contract notes (Elysium)

Source: [`contracts/src/ElysiaLedger.sol`](../contracts/src/ElysiaLedger.sol). Tests: [`contracts/test/`](../contracts/test/). **Deployed on Elysium** (block 16,077,218): see [smart_contract.md](../contracts/smart_contract.md).

## Purpose

Prove what ELYSIA predicted and when, for one asset (HYPE), on a chain without an on-chain price feed. The contract holds no funds.

## Roles

| Role | Can |
|---|---|
| Owner (Deployer) | `setAgent`, `setMinMoveBps`, two-step ownership transfer. Renouncing is disabled |
| Agent | `commit`, `reveal` |
| Anyone | Read predictions, `computeHash`, `candleTimes` |

## Constants

| Name | Value |
|---|---|
| Horizon | whole hours, 1 hour to 30 days |
| Candle interval | 1 hour |
| Reveal window | 7 days after the end candle opens |
| Price decimals | 8 |
| Asset identifier | WHYPE `0xbA876237B0F021A6c6D852d6c26E107997cC5E81` |

## Commit

`commit(hash, horizon)` rejects a zero hash, a reused hash and an invalid horizon. It stores the time and the current `minMoveBps`.

`hash = keccak256(abi.encode(string text, address asset, uint8 direction, uint32 horizon, bytes32 salt))`, with direction 1 = up and 2 = down. The TypeScript implementation is tested against the vectors in [`packages/shared/test-vectors/`](../packages/shared/test-vectors/); the Solidity tests do not read them yet. The horizon must match the one inside the hash, or the call can never be revealed.

## Reveal and scoring

`reveal(id, text, direction, salt, startPrice, endPrice)` recomputes the hash and requires:

- both prices above zero;
- the end candle has opened;
- no more than 7 days have passed since then;
- the call has not been revealed.

`startAt` is the first hour boundary after the commit. `endAt` is the first hour boundary after commit plus horizon.

`returnBps = (endPrice - startPrice) * 10000 / startPrice`. An up call wins when the end price is higher, a down call when it is lower, and the move is at least the `minMoveBps` stored at commit.

## Trust model

The contract does **not** verify prices. The agent supplies them, and a wrong value cannot be corrected on-chain. Anyone can compare `startPrice` and `endPrice` in the `Revealed` event with the opening price of the Hyperliquid HYPE perpetual 1-hour candle at `startAt` and `endAt`. The public candle API keeps the latest 5,000 candles.

The agent also chooses when to commit, the horizon and whether to reveal. One call a day with a 24-hour horizon is how the worker behaves; the contract does not enforce it, so it would accept several calls at once, including opposite ones. `winCount` and `sumReturnBps` mix all horizons. Unrevealed calls remain visible: compare `revealCount` with `commitCount`. `winCount` and `sumReturnBps` cover revealed calls only.

## Not covered

- No upgrade path: a change means a new deployment.
- No independent audit.
- An owner key compromise allows replacing the agent; an agent key compromise allows false commits and false prices.

## Deployment

Script: [`contracts/script/DeployElysiaLedger.s.sol`](../contracts/script/DeployElysiaLedger.s.sol). It runs only on chain 99901 and requires distinct Deployer and Agent addresses. Before broadcasting: full `forge test`, contract review, and a simulation without `--broadcast`. Broadcasting needs explicit approval and is run by a person.

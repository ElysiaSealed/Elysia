# ELYSIA — Smart Contract Plan (`ElysiaLedger`, Robinhood Chain mainnet)

Status: final plan for `dev-rh` (2026-11-13). The contract already exists in `contracts/src/ElysiaLedger.sol` (25 tests pass) but is **not deployed**. Single target: Robinhood Chain mainnet, chain ID 4663. No BurnVault, fee splitter, token, or other chain inside this contract. The $ELYS token contract is separate work (Phase F).

## 1. Current contract
| Aspect | Behavior | Notes |
|---|---|---|
| Hash | `keccak256(abi.encode(string text, address asset, uint8 direction, uint32 horizon, bytes32 salt))` | TS and Solidity share test vectors in `packages/shared/test-vectors/commit-reveal.json` |
| Access | `Ownable2Step`; one `agent` for `commit` and `reveal`; `renounceOwnership` disabled; `setAgent`, `setFeed`, `setMinMoveBps` owner only | Owner = Deployer |
| `commit(hash)` | Stores the hash, `committedAt`, a snapshot of `minMoveBps`; `hashUsed` prevents duplicates | `onlyAgent` |
| `reveal(...)` | Checks hash, direction, horizon, maturity; verifies the start and end rounds through `getRoundData` | `onlyAgent` |
| Score | Return in bps from the round prices; a win if the direction is right and ≥ `minMoveBps` (default 0 = direction only) | Definition of "win" still PENDING |
| Statistics | `commitCount`, `revealCount`, `winCount`, `sumReturnBps` | |
| Events | `Committed`, `Revealed` (text, rounds, prices), `AgentSet`, `FeedSet`, `MinMoveBpsSet` | |
| Horizon | `MIN_HORIZON = 1 hours`, `MAX_HORIZON = 365 days` | |
| Funds | Does not accept ETH, no `receive` or `payable`, no payment path | |

## 2. Roles
| Wallet | On-chain permission |
|---|---|
| Deployer | Deploy; owner: `setAgent`, `setFeed`, `setMinMoveBps` |
| Agent | Only `commit` and `reveal` |
| Treasury | No permission in the contract; only receives USDG outside the contract |

There is no Keeper: the feeds are direct Chainlink feeds, with no mock to fill. Rejecting the same address across roles in the constructor and setters is still PENDING (design recommendation).

## 3. Chainlink oracle: items to review before deployment
- Mainnet feeds in use: `RHNVDA / USD` `0x379EC4f7C378F34a1B47E4F3cbeBCbAC3E8E9F15` and `ETH / USD` `0x78F3556b67E17Df817D51Ef5a990cDaF09E8d3A9` (8 decimals, verified read-only). Assets NVDA Stock Token `0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC` and WETH `0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73`; `setFeed(asset, feed)` maps an asset to a feed.
- `_verifyStart` and `_verifyEnd` use `roundId ± 1`. On Chainlink proxy feeds, the round id holds the `phaseId` in the high bits, so jumps between phases or non-consecutive rounds make verification fail or be wrong. It must be tested against the real feeds (read-only fork simulation) and reviewed.
- The feed heartbeat and deviation determine when a round after maturity appears; reveal fails if there is no round after `maturity` yet. Observed feed data age was about 12 minutes (NVDA) and 33 minutes (ETH) at check time; the actual heartbeat is unknown.
- Stock Token feeds follow market hours: how to treat predictions outside market hours needs a decision.
- The NVDA feed name is `RHNVDA / USD`, not `NVDA / USD`.

## 3b. Review results (2026-11-13)
Read-only checks against mainnet: both feeds are Chainlink proxies; round id = `(phaseId << 64) | aggregatorRound` (phase 1, round about 1911); observed gaps between rounds up to about 5500 seconds (NVDA) and 3200 seconds (ETH); the proxy exposes `phaseAggregators(uint16)`. `contract-reviewer` review (read-only) and follow-up:

| # | Finding | Status |
|---|---|---|
| 1 | An end round = round 1 of a new phase did not check the last round of the previous phase (the agent could choose the end price) | **Fixed**: `_verifyPreviousPhase` through `phaseAggregators`, fail-closed; 4 new tests |
| (1b) | A start round = last round of a phase did not check the first round of the next phase | **Fixed**: phase boundary check in `_verifyStart`; 2 tests |
| 7 | `setFeed` without validation | **Partly fixed**: rejects zero asset, zero feed, and a feed without code (`InvalidFeed`). `decimals` and `description` checks happen in the configuration script, not in the contract |
| 11 | Deploy script without a chain guard | **Fixed**: `require(block.chainid == 4663)` |
| 2 | Reveal is optional with no deadline: a losing prediction could stay unrevealed so the win rate looks better | **Head Dev decision**: a reveal deadline with `expired` counted as a loss, or `winCount / commitCount` as the official metric |
| 3 | A single EOA owner can replace feeds and the agent, retroactively for already committed predictions | **Head Dev decision**: write-once feed or timelock, multisig owner, reject the same address across roles |
| 4 | No age limit on the start price or lateness limit on the end price; events do not include `updatedAt` | **Decision**: limit values (waiting on heartbeat and market hours), add `updatedAt` to events |
| 5 | `try/catch` swallows every revert as "round does not exist" | Noted; needs a read-only fork test against the real feeds |
| 6 | `text` length is unlimited | **Decision**: a limit (proposed 1024 bytes) |
| 8 | Hash without chain ID and contract address | **Decision** before deployment: cannot be changed afterwards; changing the scheme means updating the contract, TS utilities, and vectors |
| 9 | Inclusive time bounds, return rounding to zero, `evm_version = cancun` not verified on the target chain | Noted; verify opcodes on a fork before deployment |
| 10 | No pause or upgrade | Intentional; an external audit is strongly recommended |

The contract is **not ready to deploy**: findings 2, 3, 4, 6, and 8 need decisions and possibly contract changes. Those changes cannot be made after a mainnet deployment.

## 4. Security and design
- Reentrancy: no value transfer.
- One agent; rotation through the owner. A single EOA owner (Deployer) is a central point: consider a multisig before mainnet.
- A length limit for `text` in `reveal` needs to be set for gas and event size.
- Mandatory review before deployment: full `forge test`, extra fuzzing for round verification, the `contract-reviewer` agent, and human review. An external audit is strongly recommended because mainnet cannot be undone.
- No fee, treasury, or burn in the contract.

## 5. Tests
Unit and fuzz tests for commit, reveal, access, duplicate hash, maturity, and round verification (`contracts/test/ElysiaLedger.t.sol`); substitute tests with `MockAggregator` only to test round behavior. Add tests with Chainlink phase-style rounds and a text length limit. Update `forge snapshot`; export the ABI through `scripts/export-abi.mjs`.

## 6. Deployment (plan; not executed)
Prerequisites: Deployer and Agent wallets verified (`pnpm check:wallets`, `cast chain-id` = 4663 through the official RPC), enough ETH balance for gas, a keystore named `elysia-deployer`, approval of R2 and R3 in the roadmap.
Order: `forge script script/DeployElysiaLedger.s.sol` simulation without `--broadcast` → deployment by a human (keystore password typed by a human) → verification on Blockscout → `setAgent` → `setFeed` for NVDA and WETH → one commit and reveal with the shortest horizon → set `ELYSIA_LEDGER_ADDRESS` and record the address in `packages/contracts-abi/addresses/mainnet.json` (Elysia addresses only).
The `DeployElysiaLedger.s.sol` script still mentions the testnet RPC in its comment: update it before use.

## 7. $ELYS token contract and burn
The new token contract and launch plan are a separate decision (Phase F, gate R6). Burn history is read from the CA given by the PM; there is no ELYSIA-made burn contract.

## 8. Decisions requested
1. Definition of "win" (`minMoveBps`).
2. Rejecting the same address across roles and using a multisig owner.
3. Treatment of Stock Token predictions outside market hours.
4. `text` length limit.
5. External audit before or after deployment.

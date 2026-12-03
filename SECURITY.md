# Security Policy

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Report it privately through GitHub: open the [Security tab](https://github.com/ElysiaSealed/Elysia/security) of this repository and choose **Report a vulnerability**.

Include what you found, how to reproduce it, and what an attacker could gain. Never send private keys or seed phrases; we will not ask for them.

## Scope

- Smart contracts in `contracts/src`
- API, worker, indexer and web code in `apps/` and `packages/`
- Commit-reveal integrity and RiskGuard bypasses

Third-party contracts, chains and services are out of scope; report those to their owners.

## Testing rules

Test against your own local setup. Do not attack the live site or infrastructure, and do not send transactions that affect other users.

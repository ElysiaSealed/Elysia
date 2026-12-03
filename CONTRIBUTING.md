# Contributing

## Requirements

Node.js 22 or newer, pnpm 10, and [Foundry](https://getfoundry.sh).

## Setup

```sh
pnpm install                       # also enables the git hooks
sh scripts/install-contract-libs.sh
```

Copy `.env.example` to `.env` for local values. Never commit `.env`, private keys or API keys.

## Checks

```sh
pnpm typecheck
pnpm build
pnpm test:scripts
pnpm test:non-db
cd contracts && forge test
```

Database tests run only when `TEST_DATABASE_URL` points to a local database named `elysia_test`.

## Conventions

- Code, comments, documentation and commit messages are in English.
- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org), subject up to 100 characters. A hook rejects other formats.
- RiskGuard is fail-closed. A change to its rules needs tests for both blocked and allowed text.
- Schema changes use a new migration; do not edit an existing one.

## Pull requests

Keep each pull request to one change, describe how you tested it, and make sure CI passes.

Report security problems as described in [SECURITY.md](SECURITY.md), not in a public issue.

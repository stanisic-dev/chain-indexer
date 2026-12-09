# Contributing

Thanks for looking. Small, focused pull requests are easiest to review.

## Setup

```bash
git clone --recurse-submodules https://github.com/stanisic-dev/chain-indexer && cd chain-indexer
npm ci                       # Node 22.13+ (uses node:sqlite)
curl -L https://foundry.paradigm.xyz | bash && foundryup   # forge + anvil, for contracts and the anvil suite
npm run verify               # lint, types, unit + property tests, contracts, anvil suite, e2e
```

`npx playwright install chromium` once for the e2e suite, or point `CHROME_PATH` at an existing Chromium.

## Where things go

- A new protocol is a new decoder in `packages/core/src/decoders.ts`, with a test that builds a real log with viem
  (see `packages/core/test`). If the decoder needs pool metadata, set `needsPool` and let the resolver handle it.
- Anything that touches the indexer's write path needs the reorg property test to stay green on both SQLite and
  PGlite. If the reorg behaviour changes on purpose, update [ADR 0001](docs/adr/0001-reorg-strategy.md) first.
- Contract changes keep 100 % coverage and update `.gas-snapshot` (`npm run snapshot -w @chain-indexer/contracts`).
  A change that weakens an invariant in [ADR 0005](docs/adr/0005-contract-invariants.md) needs a new ADR.
- Dashboard changes: check dark and light themes at 390 px and 1440 px. Text in the dashboard is English.

## Style

- TypeScript strict, ESM, Prettier (`npm run format`), ESLint. No default exports.
- Commits follow [Conventional Commits](https://www.conventionalcommits.org/): `feat(indexer): …`,
  `fix(api): …`, `test(core): …`, `docs: …`.
- Tests describe behaviour ("rolls back to the common ancestor"), not implementation.

## Reporting bugs

Use the issue templates. For an indexing bug, the chain, block range and config are usually enough to reproduce it.
Never paste an RPC URL that contains an API key.

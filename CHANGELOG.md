# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.0.0] - 2026-12-09

### Added
- Docker Compose stack: anvil, a seeded trading scenario that forks the chain periodically, indexer, Postgres, API
  and dashboard, all bound to localhost with movable ports.
- GitHub Actions: CI on Node 22 and 24 (lint, types, coverage), contracts (forge, gas snapshot, coverage,
  Slither), the anvil suite, Playwright e2e and the Docker build. Pages workflow with separate build and deploy
  jobs. Tag-driven releases with notes from this file.
- Architecture document, six decision records, roadmap, contributing and security policies.

### Fixed
- A reorg that replaced exactly `reorgWindow` blocks (for example two forks between polls) was refused as too
  deep: the indexer kept one header too few. It now keeps `reorgWindow + 1`, found by the property test.

### Tests
- Unit tests for the JSON-RPC client (batching, retries, range splitting), the pool resolver, config, the database
  adapters, the V2 swap and generic event decoders and the price helpers. Coverage gate passes on a fresh clone.

## [0.9.0] - 2026-12-09

### Added
- Playwright e2e suite for the dashboard on desktop and mobile viewports.
- Reorg visualiser: replays a trace recorded by running the indexer against anvil across two forks.

### Fixed
- The snapshot tool reads the Uniswap V3 fee tier on-chain instead of assuming 0.3 %.
- Bubble map fills its box at every aspect ratio; range tile no longer truncates.

## [0.8.0] - 2026-12-09

### Added
- Dashboard token page: candles from swaps, whale feed with percentile thresholds, address bubble map, holder
  distribution, top traders, address drawer; dark and light themes.
- Snapshot and live API data sources behind one `TokenData` shape.
- `tools/snapshot.ts`: indexes a public Base pool into a compact static JSON (≈ 0.45 MB for five days).

## [0.7.0] - 2026-12-09

### Added
- `packages/devnet`: anvil lifecycle, chain-guarded deployments, seeded trading scenario, `anvil_reorg` and
  `evm_snapshot`/`evm_revert` forks, and a suite that runs the indexer against a real node.

## [0.6.0] - 2026-12-09

### Added
- Contracts: TokenVesting, StakingRewards, Timelock, MerkleAirdrop with unit, fuzz and invariant tests
  (100 % line and branch coverage), gas snapshot, Slither report, anvil-only deploy script, and a demo pool that
  emits Uniswap V3 `Swap` events.

## [0.5.0] - 2026-12-09

### Added
- CLIs for the indexer (`--config`, `--once`, metrics server) and the API.

## [0.4.0] - 2026-12-09

### Added
- `packages/api`: REST and GraphQL over the store; keyset pagination; ETag and an LRU cache keyed by data
  generation, so a rollback can never serve a stale page.

## [0.3.0] - 2026-12-09

### Added
- Reorg handling: tip and parent-hash checks, mid-fetch consistency checks, common-ancestor search, atomic
  rollback with a reorg log, `DeepReorgError` beyond the window.
- Property test of the whole step loop against random forks on SQLite and Postgres (PGlite).

## [0.2.0] - 2026-12-09

### Added
- `packages/indexer`: `Db` drivers for `node:sqlite` and Postgres, `Store` with idempotent upserts, rate-limited
  batching JSON-RPC client with `eth_getLogs` range splitting, Prometheus metrics, pool metadata resolver.

## [0.1.0] - 2026-12-09

### Added
- Monorepo scaffold: npm workspaces, strict TypeScript, ESLint, Prettier, Vitest.
- `packages/core`: event ABIs, decoders for ERC-20 `Transfer` and Uniswap V2/V3 `Swap`, price maths and analytics
  (holders, OHLC, whales, top traders, address graph).

[Unreleased]: https://github.com/stanisic-dev/chain-indexer/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/stanisic-dev/chain-indexer/compare/v0.9.0...v1.0.0
[0.9.0]: https://github.com/stanisic-dev/chain-indexer/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/stanisic-dev/chain-indexer/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/stanisic-dev/chain-indexer/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/stanisic-dev/chain-indexer/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/stanisic-dev/chain-indexer/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/stanisic-dev/chain-indexer/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/stanisic-dev/chain-indexer/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/stanisic-dev/chain-indexer/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/stanisic-dev/chain-indexer/releases/tag/v0.1.0

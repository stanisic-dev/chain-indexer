<!-- chain-indexer · README styled per stanisic-dev README-STYLE.md -->
<p align="center">
  <a href="https://stanisic-dev.github.io/chain-indexer/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/media/banner-dark.png">
      <source media="(prefers-color-scheme: light)" srcset="docs/media/banner-light.png">
      <img alt="chain-indexer — Reorg-safe EVM indexer + Solidity suite" src="docs/media/banner-dark.png" width="100%">
    </picture>
  </a>
</p>

<div align="center">

# chain-indexer

**A reorg-safe EVM indexer with a REST + GraphQL API, a token dashboard, and the Solidity suite it was built to watch.**

[![CI](https://github.com/stanisic-dev/chain-indexer/actions/workflows/ci.yml/badge.svg)](https://github.com/stanisic-dev/chain-indexer/actions/workflows/ci.yml)
![Node 22 | 24](https://img.shields.io/badge/node-22%20%7C%2024-3c873a)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)
![Solidity 0.8.24](https://img.shields.io/badge/Solidity-0.8.24-363636)
![Foundry](https://img.shields.io/badge/tested%20with-Foundry-f5a623)
![SQLite | Postgres](https://img.shields.io/badge/storage-SQLite%20%7C%20Postgres-336791)
![License: MIT](https://img.shields.io/badge/license-MIT-blue)

<a href="https://stanisic-dev.github.io/chain-indexer/"><img alt="Open the live demo" src="https://img.shields.io/badge/%E2%96%B6%20%20Live%20demo-stanisic--dev.github.io%2Fchain--indexer-ff5a1f?style=for-the-badge"></a>

[Architecture](docs/ARCHITECTURE.md) · [Decisions](docs/adr/) · [Contracts](contracts/README.md)

<img src="docs/media/hero.gif" alt="The dashboard: candles built from swaps, whale feed and bubble map, then the reorg visualiser stepping through a fork and rollback" width="900">

<sub>Token page on real Base data, then the reorg visualiser replaying a fork. <a href="docs/media/hero.mp4">MP4 version</a></sub>

</div>

I built the first version of this inside a self-custody wallet I work on: token explorer pages, an indexer
behind them, whale alerts and a contract launcher. Those pages broke in a very specific way. A block
got replaced, a swap that never happened stayed in the database, and a candle grew a wick nobody traded. This repo
is the standalone rewrite. The reorg handling comes first and is proven by property tests against SQLite,
Postgres and a real `anvil` node. Everything else, the API, the charts and the contracts, is built on top of it.

## Quick start

```bash
git clone --recurse-submodules https://github.com/stanisic-dev/chain-indexer && cd chain-indexer
docker compose up --build        # anvil + seeded trading scenario + indexer + Postgres + API + dashboard
open http://localhost:8080       # the dashboard follows the local chain live, reorgs included
```

No Docker? `npm ci && npm run dev` serves the dashboard on the bundled Base snapshot. `npm run verify` runs
everything CI runs.

## What's inside

| Package | What it does |
| --- | --- |
| [`packages/indexer`](packages/indexer) | JSON-RPC reader (rate limiter, batching, adaptive `eth_getLogs` range splitting), backfill + live tail, **reorg detection and atomic rollback**, idempotent upserts, SQLite or Postgres, Prometheus metrics. |
| [`packages/core`](packages/core) | Pluggable decoders (ERC-20 `Transfer`, Uniswap V2/V3 `Swap`, the contract suite's events, any ABI), price maths, and the analytics: holders, OHLC from swaps, whales, top traders, address graph. |
| [`packages/api`](packages/api) | REST (`/api/v1/…`) and a small GraphQL endpoint: pools, swaps, OHLC at any interval, holders and distribution, top traders, address activity, reorg log. Keyset pagination, ETag + LRU cache invalidated by reorgs. |
| [`apps/dashboard`](apps/dashboard) | Vite + TypeScript, no framework. Token page (candles, whale feed, bubble map, holder distribution, top traders) and a **reorg visualiser**. Dark and light, 360 px to 1920 px. |
| [`contracts`](contracts) | TokenVesting, StakingRewards, Timelock, MerkleAirdrop (OpenZeppelin 5.1). Unit, fuzz and invariant tests, 100 % line and branch coverage, gas snapshot, Slither with 0 high/medium. |
| [`packages/devnet`](packages/devnet) | Starts and stops anvil, deploys the suite and a demo pool, drives a seeded trading scenario and forces reorgs with `anvil_reorg` / `evm_revert`. |

## Features

- **Reorg-safe by construction.** It keeps a window of block hashes and checks ancestry before every extension.
  When the chain changes it finds the common ancestor and rolls back in one transaction, keeping a record of the
  reorg. A reorg deeper than the window stops the indexer loudly instead of serving bad data.
  ([ADR 0001](docs/adr/0001-reorg-strategy.md))
- **Same rows as a fresh re-index.** A fast-check property test mines, forks and serves stale reads at random, on
  SQLite and on Postgres (PGlite). The final database always equals a clean re-index of the final chain.
- **Runs on public RPCs.** Token-bucket rate limiting, JSON-RPC batching and retries with backoff. When a node says
  "range too large", `eth_getLogs` splits the range in half and tries again.
- **Decoders are plugins.** A decoder is an object with `topics` and a pure `decode()`. The registry merges every
  filter into one `eth_getLogs` call. ([ADR 0003](docs/adr/0003-decoder-plugins.md))
- **Analytics that answer real questions.** Candles at 1m to 1d straight from swaps. Traders are counted by the
  transaction sender, not the router. Holder rankings and distribution, whale percentiles, and an address graph.
- **One schema, two databases.** `node:sqlite` with zero setup locally, Postgres in compose.
  ([ADR 0002](docs/adr/0002-sqlite-and-postgres.md))
- **Observable.** `/metrics` exposes blocks behind head, RPC calls and errors, rows written, reorgs and rollback
  depth.

## The demo

The [GitHub Pages build](https://stanisic-dev.github.io/chain-indexer/) has two sources:

- **Base snapshot**: five days of the Uniswap V3 WETH/USDC 1 % pool on Base, indexed by this indexer from a public
  RPC (`tools/snapshot.ts`). It covers about 2.9k swaps, each traced to its transaction sender, plus balances read
  at the last block. The file is 0.45 MB.
- **Local anvil**: the same page reading the API of `docker compose up`, refreshing as blocks arrive and forks
  roll back.

The reorg visualiser replays `tools/record-reorg.ts`. That script runs the real indexer against anvil and forks it
twice. Every frame shows the node's actual canonical hashes next to what the indexer had stored at that moment.

<table>
<tr>
<td><img src="docs/media/token-dark.png" alt="Token page, dark theme"></td>
<td><img src="docs/media/reorg-dark.png" alt="Reorg visualiser in the middle of a fork"></td>
</tr>
<tr>
<td><img src="docs/media/token-light.png" alt="Token page, light theme"></td>
<td><img src="docs/media/mobile.png" alt="Token page and reorg visualiser at 390 px"></td>
</tr>
</table>

## Using it

```bash
# Index a pool from a public RPC into SQLite, then serve it
cat > indexer.json <<'JSON'
{
  "rpcUrl": "https://base-rpc.publicnode.com",
  "rps": 4,
  "maxLogRange": 50000,
  "startBlock": 68200000,
  "confirmations": 30,
  "resolveTxSenders": true,
  "tokens": ["0x4200000000000000000000000000000000000006"],
  "pools": { "0x0b1c2dcbbfa744ebd3fc17ff1a96a1e1eb4b2d69": { "protocol": "uniswap-v3", "base": "WETH" } }
}
JSON
npx tsx packages/indexer/src/bin/indexer.ts --config indexer.json        # backfill, then follow the head
DATABASE_URL=sqlite:./chain-indexer.db npx tsx packages/api/src/bin/api.ts
curl 'localhost:8787/api/v1/pools/0x0b1c2dcbbfa744ebd3fc17ff1a96a1e1eb4b2d69/ohlc?interval=3600'
```

```graphql
# POST /graphql
{
  candles(pool: "0x0b1c2dcbbfa744ebd3fc17ff1a96a1e1eb4b2d69", interval: 900) { t o h l c v trades }
  topTraders(pool: "0x0b1c2dcbbfa744ebd3fc17ff1a96a1e1eb4b2d69", first: 3) { address volume buys sells }
  reorgs(first: 5) { ancestor depth }
}
```

The full endpoint list is in [packages/api/README.md](packages/api/README.md).

## Tests

| Suite | Count | Runs |
| --- | --- | --- |
| Unit + property (core, indexer, api, dashboard data) | 86 | `npm test` (coverage gate in CI) |
| Reorg property test | 120 runs SQLite + 25 runs Postgres | part of `npm test` |
| Indexer against a real anvil | 5 | `npm run test:anvil` |
| Solidity unit, fuzz, invariant | 87 | `npm run contracts:test` |
| Dashboard e2e (Playwright, desktop + mobile) | 16 | `npm run e2e` |

`npm run verify` runs all of it, the same as CI.

## Limits

- One chain per indexer process. Run several processes for several chains.
- Reorgs deeper than `reorgWindow` (default 64 blocks) stop the indexer instead of being repaired.
- Holder balances come from indexed `Transfer` events. A token that changes balances without them (rebasing,
  reflection) is outside what this measures.
- Backfill speed is whatever the RPC allows. Months of a busy pool from a free endpoint takes hours, which is why
  the demo ships a snapshot.
- The contracts are tested, not audited. Do not put real money behind them on the strength of this README.

## Docs

- [ARCHITECTURE.md](docs/ARCHITECTURE.md): components, data flow, the step loop.
- [Decision records](docs/adr/): reorgs, storage, decoders, why not The Graph, invariants, demo data.
- [ROADMAP.md](ROADMAP.md) · [CHANGELOG.md](CHANGELOG.md) · [CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md)

## Roadmap

What is planned next is in [ROADMAP.md](ROADMAP.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Issues and pull requests are welcome. Please keep changes small and run the tests before opening a PR; a bug report with a failing input is the most useful thing you can send me.

## License

MIT © Stanišić (stanisic-dev)

---

<p align="center">
  <a href="https://github.com/stanisic-dev"><img alt="stanisic-dev" src="docs/media/banner-mark.svg" width="28" height="28"></a><br>
  <sub>Part of the <a href="https://github.com/stanisic-dev"><b>stanisic-dev</b></a> portfolio · built by Stanišić in Belgrade · <a href="mailto:stanisic.dev@gmail.com">stanisic.dev@gmail.com</a></sub>
</p>

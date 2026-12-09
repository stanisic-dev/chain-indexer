# ADR 0004 — Why not The Graph (or another hosted indexer)

- Status: accepted
- Date: 2026-12-09

## Context

Subgraphs, hosted indexer APIs and data platforms already answer "give me the swaps of this pool". This project
writes its own indexer anyway.

## Decision

Own indexer, for these reasons:

- **The reorg behaviour is the product here.** The dashboard shows how the indexer handles forks, and the tests prove
  that data after a fork equals a fresh re-index. With a hosted indexer that logic is someone else's black box.
- **Runs anywhere with one RPC URL.** Local anvil, a fork, a testnet, a chain no hosted indexer supports yet. No
  graph-node, IPFS or deployment step; `docker compose up` is the whole stack.
- **Analytics that are awkward in a subgraph.** Holder rankings from transfers, OHLC built at query time for any
  interval, whale percentiles, top traders by the transaction's `from` (not the router), the address graph. In a
  subgraph these become entity bookkeeping in AssemblyScript mappings. Here they are plain TypeScript functions in
  `packages/core/src/analytics.ts`, tested with fast-check.
- **Cost and limits are visible.** Public RPCs, an explicit rate limiter, adaptive `eth_getLogs` range splitting.
  Nothing is metered by a third party.

## Consequences

- We maintain the ingestion code (≈ 1k lines) and its tests.
- No decentralised indexing network, no query marketplace. For a token dashboard or an internal tool that is not a
  loss. For a protocol that wants third parties to serve its data, a subgraph next to this would still make sense.
- Throughput is bounded by the RPC. Backfilling a busy pool over months from a free public endpoint takes a while.
  That is why the demo ships a pre-indexed snapshot.

# ADR 0006 — A static snapshot plus a recorded trace for the public demo

- Status: accepted
- Date: 2026-12-09

## Context

The dashboard should be clickable on GitHub Pages without anyone running a node, and still show real data and a real
reorg.

## Decision

- `tools/snapshot.ts` runs the actual `Indexer` against a public Base RPC for one well-known pool (Uniswap V3
  WETH/USDC), resolves each swap's transaction sender, reads `balanceOf` for the most active traders at the last
  block, and writes a compact JSON: addresses are interned into one array and rows are tuples. Five days ≈ 3k swaps
  ≈ 0.45 MB. The limit is 5 MB, checked by a test.
- `tools/record-reorg.ts` starts one anvil, deploys the demo market, runs the indexer and forces two forks
  (`anvil_reorg` and `evm_revert` plus a longer branch). Every frame it writes is an observation: the node's canonical
  hashes, the hashes the indexer stored, its cursor and row counts. The reorg visualiser replays those frames.
- The same dashboard switches to live mode (`?source=live`, default inside `docker compose`) and reads the API.

## Consequences

- The public demo is honest: nothing in it is drawn by hand.
- The snapshot ages. It shows the time it was taken and the block range, and `tools/snapshot.ts` refreshes it in one
  command.

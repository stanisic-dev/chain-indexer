# Roadmap

What is done is in [CHANGELOG.md](CHANGELOG.md). Next, roughly in order:

## Near
- **Finality-aware cursor.** Read `finalized` / `safe` block tags where the chain supports them. Prune the header
  window below `finalized` and report "final" and "head" separately in `/status`.
- **Log subscriptions.** An optional `eth_subscribe("logs")` fast path for the head. Polling stays as the source of
  truth for ancestry checks.
- **Uniswap V4 decoder.** A singleton `PoolManager` with `PoolKey`-addressed pools. The decoder needs the pool
  resolver to map `PoolId` → currencies, which fits the existing `needsPool` hook.

## Later
- **Multi-chain in one process.** One `Indexer` per chain sharing a Postgres schema with a `chain_id` column.
- **Materialised candles.** Pre-aggregate 1m candles on write for pools with millions of swaps; build larger
  intervals from those.
- **Trace-level transfers.** Native-asset movements from `debug_traceBlock` where the node allows it.
- **Dashboard:** pick any indexed pool from the API; compare two pools; export CSV.

## Not planned
- A hosted service or a token. This is a library and a reference deployment.
- Writing to chains. The devnet package deploys to chain id 31337 only, by design.

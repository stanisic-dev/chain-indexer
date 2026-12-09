# ADR 0003 — Decoders are plain objects keyed by topic0, and they write rows, not events

- Status: accepted
- Date: 2026-12-09

## Context

The indexer has to understand ERC-20 `Transfer`, Uniswap V2 and V3 `Swap` and the events of the contract suite in
`contracts/`. Adding one more protocol should not mean touching the indexer loop or the reorg logic.

## Decision

A decoder is:

```ts
interface Decoder {
  name: string;
  topics: Hex[];            // topic0 values it handles (also the eth_getLogs topic filter)
  addresses?: Hex[];        // optional address filter (also part of the eth_getLogs filter)
  needsPool?: boolean;      // ask the indexer to resolve pool metadata (tokens, decimals) first
  decode(log, ctx, out): void;  // push rows into `out.transfers | out.swaps | out.events`
}
```

- The `DecoderRegistry` merges every decoder's topics and addresses into one `eth_getLogs` filter, so adding a decoder
  does not add RPC calls per block.
- Decoders are pure: given a log and a context (`timestamp`, resolved `pool`, `txFrom`), they produce rows. They do
  no I/O. Metadata (`token0`, `decimals`) is resolved by a `PoolResolver` the indexer owns, cached in the `pools`
  table.
- The rows carry `block_number`, `log_index` and `block_hash`, so every decoder's output is reorg-safe automatically.
  Rollback is table-wide by block number.
- A generic `abiEventsDecoder(abi, addresses)` turns any event of a given ABI into a `contract_events` row with
  JSON-encoded arguments. The contract suite uses it.

## Consequences

- New protocol = one file and a test with a real encoded log (viem `encodeEventTopics`/`encodeAbiParameters`).
- Decoders cannot do per-log RPC calls. Something that needs on-chain state per log (e.g. reading a pool's fee on every
  swap) must go through a resolver with a cache. That keeps backfill speed predictable.
- Four-topic `Transfer` logs (ERC-721) share topic0 with ERC-20. The ERC-20 decoder skips them by topic count instead
  of producing nonsense amounts.

# ADR 0001 — Reorg strategy: hash-ancestry window, atomic rollback, idempotent upserts

- Status: accepted
- Date: 2026-12-09

## Context

EVM chains reorganise. On an L2 like Base it is usually one or two blocks from the sequencer. On L1 it is rare but real.
On a dev chain (`anvil_reorg`, `evm_revert`) it happens whenever someone wants it. An indexer that only ever
appends will slowly fill up with rows from blocks that no longer exist: swaps that never happened, balances that are
wrong, candles with phantom wicks.

Common answers:

1. **Wait for finality** (index only `head - N`). Simple, but the data is always N blocks late, and "N" is a guess
   on chains without a finality gadget.
2. **Trust `removed: true` on log subscriptions.** Only works for a live websocket that never drops, and says nothing
   about blocks you indexed before a restart.
3. **Keep recent block hashes and check ancestry** before every extension; roll back when the chain we stored is no
   longer the canonical chain.

## Decision

Option 3, with option 1 available as a knob (`confirmations`).

- The `blocks` table keeps `(number, hash, parent_hash, timestamp)` for the last `reorgWindow + 1` blocks (default
  64), so a reorg that replaces the whole window still finds its ancestor.
- Before extending from `cursor` to `to`, the indexer:
  1. re-reads the stored tip's header and checks its hash is still canonical;
  2. checks that the `parentHash` of block `cursor + 1` equals the stored tip hash;
  3. fetches headers and logs for the range, checks the headers link (`parentHash` chain) and that every log's
     `blockHash` matches its header. A mismatch here means the node reorged *during* the fetch: the step returns
     `retry`, nothing is written.
- If 1 or 2 fails, `unwind()` walks the stored window from newest to oldest, comparing each stored hash with the node's
  canonical hash for that number (only numbers `≤ head`; a shorter new branch is handled the same way). The newest
  match is the common ancestor.
- One database transaction deletes every row with `block_number > ancestor` from every table, deletes the headers
  above it, sets the cursor to the ancestor and writes a `reorgs` record (old head, depth, both hash lists).
- Rows are keyed by `(block_number, log_index)` and written with upserts, so replaying a range is harmless.
- A reorg deeper than the stored window throws `DeepReorgError` and stops the indexer. Silently continuing would mean
  serving data we cannot vouch for.

## Consequences

- Data is live at the head and still correct after a fork. This is proven by the property test
  (`packages/indexer/test/reorg.property.test.ts`): random mine/reorg/stale-read sequences on SQLite and on Postgres
  (PGlite) always end with exactly the rows a fresh re-index of the final chain produces. The anvil suite
  (`packages/devnet/test/reorg.anvil.test.ts`) does the same against a real node.
- One extra header read per step (the tip check). For public RPCs this is a small fraction of the `eth_getLogs` cost.
- The window costs `reorgWindow + 1` small rows. Deep-reorg protection is exactly as deep as the window. That is a
  conscious, configurable limit, not an accident.

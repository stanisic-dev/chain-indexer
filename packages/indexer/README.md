# @chain-indexer/indexer

Backfills a block range, then follows the head. It detects reorgs and rolls them back atomically.

```bash
npx tsx packages/indexer/src/bin/indexer.ts --config indexer.json          # run forever
npx tsx packages/indexer/src/bin/indexer.ts --config indexer.json --once   # backfill to endBlock/head, exit
```

| Config key | Default | Meaning |
| --- | --- | --- |
| `rpcUrl` (`RPC_URL`) | `http://127.0.0.1:8545` | any JSON-RPC endpoint |
| `rps` (`RPS`) | 5 | request budget; batches count as their size |
| `rpcBatchSize` | 20 | JSON-RPC batch size for header and receipt reads |
| `maxLogRange` | 2000 | largest `eth_getLogs` span per call; a "range too large" error splits it in half |
| `database` (`DATABASE_URL`) | `sqlite:./chain-indexer.db` | or `postgres://…` |
| `startBlock` / `endBlock` | 0 / — | range; without `endBlock` it follows the head |
| `batchSize` | 500 | blocks per step |
| `reorgWindow` | 64 | headers kept for ancestry checks; deeper reorgs stop the indexer |
| `confirmations` (`CONFIRMATIONS`) | 0 | stay this many blocks behind the head |
| `resolveTxSenders` | false | read each swap transaction's `from` so traders are people, not routers |
| `tokens`, `pools`, `suiteContracts` | — | what to decode; empty lists mean "not indexed" |
| `metricsPort` (`METRICS_PORT`) | — | serve `/metrics` and `/health` |

The step loop and the rollback are described in [ADR 0001](../../docs/adr/0001-reorg-strategy.md).

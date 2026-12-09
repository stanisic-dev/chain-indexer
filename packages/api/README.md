# @chain-indexer/api

Read-only HTTP API over an indexer database. Plain `node:http`, no framework.

```bash
DATABASE_URL=sqlite:./chain-indexer.db PORT=8787 npx tsx packages/api/src/bin/api.ts
```

## REST

All lists are newest first. List endpoints take `limit` (default 50, max 500) and return
`{ items, next }`. Pass `next` back as `cursor`. Cursors are keyset positions (`block:logIndex`), so a page never
shifts when new blocks arrive.

| Endpoint | Returns |
| --- | --- |
| `GET /api/v1/status` | cursor, indexed tip, row counts, last reorg |
| `GET /api/v1/pools` · `/pools/:address` | pools seen, with token metadata and which side is the base |
| `GET /api/v1/pools/:address/swaps` | decoded swaps with price, base amount, quote volume, trader |
| `GET /api/v1/pools/:address/ohlc?interval=` | candles from swaps; `interval` ∈ 60, 300, 900, 3600, 14400, 86400 |
| `GET /api/v1/pools/:address/top-traders?limit=` | volume, trades, buys/sells, net base and quote per trader |
| `GET /api/v1/pools/:address/whales?min=&limit=` | swaps at or above `min` quote volume |
| `GET /api/v1/tokens/:address/holders` | balances computed from every indexed `Transfer` |
| `GET /api/v1/tokens/:address/distribution` | holder buckets by order of magnitude |
| `GET /api/v1/tokens/:address/graph?nodes=` | the busiest addresses and the transfer links between them |
| `GET /api/v1/tokens/:address/transfers` | transfers of a token |
| `GET /api/v1/addresses/:address/activity` | an address's transfers and swaps, merged |
| `GET /api/v1/reorgs` | every rollback: old head, common ancestor, depth |
| `GET /api/v1/blocks` | the header window the indexer keeps for ancestry checks |
| `POST /graphql` | see below |
| `GET /metrics` · `GET /health` | Prometheus text · liveness |

## Caching

Every response carries an `ETag` and `x-data-generation`. The generation is `cursor.lastReorgId`, so it changes
on every new block and on every rollback. Responses are cached in an LRU keyed by URL and generation, so a reorg
can never serve a pre-reorg page. Clients that send `If-None-Match` get `304`.

## GraphQL

The schema mirrors the REST resources (`status`, `pools`, `swaps`, `transfers`, `candles`, `topTraders`,
`holders`, `activity`, `reorgs`). Queries are capped at 4 kB and the endpoint is read-only.

```graphql
{
  candles(pool: "0x…", interval: 900) { t o h l c v trades }
  topTraders(pool: "0x…", first: 3) { address volume buys sells }
  reorgs(first: 5) { ancestor depth oldHead }
}
```

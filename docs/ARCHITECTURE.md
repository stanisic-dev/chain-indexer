# Architecture

```mermaid
flowchart LR
  subgraph chain[EVM node]
    RPC[(JSON-RPC)]
  end
  subgraph indexer[packages/indexer]
    RL[RateLimiter + batching] --> RPCc[JsonRpc]
    RPCc --> IX[Indexer step loop]
    IX --> DEC[DecoderRegistry]
    IX --> PR[PoolResolver]
    IX --> ST[Store]
    IX --> M[Metrics]
  end
  subgraph core[packages/core]
    DEC -.uses.-> D1[ERC-20 Transfer]
    DEC -.uses.-> D2[Uniswap V2 / V3 Swap]
    DEC -.uses.-> D3[contract suite events]
    AN[analytics: holders, OHLC, whales, traders, graph]
  end
  subgraph db[(SQLite or Postgres)]
    T1[blocks · transfers · swaps · contract_events · pools · reorgs · state]
  end
  subgraph api[packages/api]
    SVC[ReadService] --> REST[REST /api/v1]
    SVC --> GQL[GraphQL]
    C[ETag + LRU by generation]
  end
  subgraph web[apps/dashboard]
    TOK[Token page]
    RV[Reorg visualiser]
  end
  RPC <--> RL
  ST --> db
  db --> SVC
  SVC -.uses.-> AN
  REST --> TOK
  REST --> RV
  SNAP[[snapshot.json]] --> TOK
  TRACE[[reorg-trace.json]] --> RV
```

## The step loop

One `step()` either indexes a range, handles a reorg, waits, or asks to retry:

```mermaid
sequenceDiagram
  participant I as Indexer
  participant N as Node
  participant S as Store
  I->>N: eth_blockNumber
  I->>S: cursor, stored tip
  alt cursor above head (shorter fork)
    I->>I: unwind()
  end
  I->>N: header(stored tip)
  alt hash changed
    I->>I: unwind() → common ancestor → rollback (one tx)
  else
    I->>N: headers(from..to) + eth_getLogs(from..to, merged filter)
    alt parentHash(from) ≠ tip, or a log's blockHash ≠ its header
      I-->>I: reorg (if the tip moved) or retry (node changed mid-fetch)
    else
      I->>I: decode logs (pure decoders, pool metadata cached)
      I->>S: commit rows + headers + cursor (one tx, upserts)
    end
  end
```

`unwind()` compares the stored window with the node's canonical hashes, newest first. It only looks at numbers at
or below the current head, which also covers a new branch that is shorter than the old one. The newest match is the
ancestor. Rows above it, from every table, are deleted in the same transaction that moves the cursor and writes the
`reorgs` record.

## Packages

| Package | Depends on | Notes |
| --- | --- | --- |
| `core` | viem (ABI coding only) | Types, ABIs, decoders, price maths, analytics, cursor encoding. The subpath exports `@chain-indexer/core/analytics` and `/types` let the browser bundle skip viem. |
| `indexer` | core, pg | `Db` (SQLite / Postgres), `Store` (schema, upserts, rollback), `JsonRpc`, `Indexer`, `Metrics`, CLI. |
| `api` | core, indexer (Store) | `ReadService`, REST router, GraphQL, cache, CLI. |
| `devnet` | core, viem | anvil lifecycle, deployments (chain id 31337 only), scenario, reorg helpers. |
| `contracts` | OpenZeppelin | Foundry project; artifacts in `contracts/out` feed devnet and Docker. |
| `apps/dashboard` | core (subpaths) | Vite build to static files; two data sources behind one `TokenData` shape. |

## Data model

| Table | Key | Written by |
| --- | --- | --- |
| `blocks` | number | header window, pruned to `reorgWindow` |
| `transfers` | (block_number, log_index) | ERC-20 decoder |
| `swaps` | (block_number, log_index) | V2 / V3 decoders, with price, base amount, quote volume, trader |
| `contract_events` | (block_number, log_index) | suite / generic ABI decoder, args as JSON |
| `pools` | address | pool resolver (tokens, decimals, base side) |
| `reorgs` | id | rollback: detected_at, ancestor, depth, old head, both hash lists |
| `state` | key | cursor and tool-specific progress |

Amounts are decimal strings: `uint256` does not fit any SQL integer type. Prices and volumes in units are
`DOUBLE PRECISION`, used for charts and rankings, never for accounting.

## Running it

| Mode | What runs | Data |
| --- | --- | --- |
| `npm run dev` | dashboard only | bundled Base snapshot + recorded reorg trace |
| `docker compose up` | anvil, scenario, indexer, Postgres, API, dashboard | live local chain with periodic reorgs |
| CLI | indexer + API from `packages/*/src/bin` | any RPC, SQLite or Postgres |

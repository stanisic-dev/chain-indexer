# Milestones

| Milestone | Scope | Tag | Exit criteria |
| --- | --- | --- | --- |
| M1 — Core | types, ABIs, decoders, analytics | v0.1.0 | decoders tested on real encoded logs; analytics property-tested |
| M2 — Ingestion | Db drivers, Store, JSON-RPC client, metrics | v0.2.0 | SQLite and Postgres (PGlite) pass the same store tests |
| M3 — Reorgs | ancestry checks, rollback, reorg log | v0.3.0 | random-fork property test equals a fresh re-index on both databases |
| M4 — API | REST, GraphQL, pagination, cache | v0.4.0 | cache invalidated by rollback; ETag/304 |
| M5 — CLIs | indexer and API binaries | v0.5.0 | backfill + follow against a public RPC |
| M6 — Contracts | vesting, staking, timelock, airdrop | v0.6.0 | invariants hold; 100 % coverage; Slither 0 high/medium |
| M7 — Devnet | anvil, deploys, scenario, forks | v0.7.0 | indexer survives `anvil_reorg` and `evm_revert` on a real node |
| M8 — Dashboard | token page, snapshot tool | v0.8.0 | real Base data; dark/light; 360–1920 px |
| M9 — Reorg visualiser + e2e | recorded trace, Playwright | v0.9.0 | e2e green on desktop and mobile |
| M10 — Ship | Docker, CI, Pages, docs | v1.0.0 | fresh clone: `npm ci && npm run verify` green; `docker compose up` live |

# ADR 0002 — SQLite by default, Postgres for shared deployments, one SQL dialect

- Status: accepted
- Date: 2026-12-09

## Context

The indexer has two audiences. Someone cloning the repo wants `npm i && npm run …` and nothing else, so no database
server. A deployed indexer behind an API wants concurrent readers, backups and a real server.

## Decision

- One `Db` interface (`run`, `all`, `get`, `transaction`) with two drivers:
  - `SqliteDb` on Node's built-in `node:sqlite` (no native addon to compile), WAL mode, `BEGIN IMMEDIATE` for writes;
  - `PostgresDb` on `pg` with a pool; the transaction gets one dedicated client.
- One schema and one set of queries, written in the intersection of both dialects: `?` placeholders (rewritten to
  `$n` for Postgres), `INSERT … ON CONFLICT … DO UPDATE`, `BIGINT` / `DOUBLE PRECISION`, no JSON operators.
- Large integers (token amounts, `uint256`) are stored as decimal `TEXT`. Neither engine has a native 256-bit type,
  and doing that maths in SQL would only lose precision.
- `DATABASE_URL` picks the driver: `sqlite:./file.db`, `sqlite::memory:` or `postgres://…`.
- Tests run both: SQLite natively and Postgres through PGlite (Postgres compiled to WASM, in-process). CI therefore
  checks the Postgres path without a service container.

## Consequences

- Zero-setup local runs; `docker compose up` uses Postgres.
- Some Postgres features are off the table in the core schema (partitioning, `NUMERIC` maths, `LISTEN/NOTIFY`). If
  aggregation in SQL becomes a bottleneck, it can be added in a Postgres-only read path in the API without touching
  the indexer's write path.

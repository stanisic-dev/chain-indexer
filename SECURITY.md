# Security policy

## Supported versions

The latest release on `main` gets fixes.

## Reporting a vulnerability

Please do not open a public issue. Use GitHub's private vulnerability reporting on this repository
(**Security → Report a vulnerability**), or email stanisic.dev@gmail.com.

Include what is affected (indexer, API, dashboard, a contract), how to reproduce it, and the impact as you see it. I
aim to reply within a few days and to agree on a disclosure date with you.

## Scope notes

- **Contracts** in `contracts/` are tested (unit, fuzz, invariant, Slither) but **not audited**. Findings are welcome;
  deploying them with real funds is at your own risk.
- **API** is read-only by design: no endpoint writes, GraphQL queries are size-capped, and inputs are validated
  addresses and bounded integers. Reports of a way to write, to read outside the indexed tables, or to exhaust the
  process with a single request are in scope.
- **Indexer** trusts its RPC endpoint for chain data. A malicious RPC can lie about the chain; that is out of scope.
  Point the indexer at a node you trust.

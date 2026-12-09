import type {
  BlockHeader,
  ContractEventRow,
  Cursor,
  DecodedRows,
  Hex,
  PoolMeta,
  ReorgRecord,
  SwapRow,
  TransferRow,
} from "@chain-indexer/core";
import type { Db, Param } from "./db.js";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS blocks (number BIGINT PRIMARY KEY, hash TEXT NOT NULL, parent_hash TEXT NOT NULL, timestamp BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS transfers (
  block_number BIGINT NOT NULL, log_index INTEGER NOT NULL, block_hash TEXT NOT NULL, tx_hash TEXT NOT NULL,
  timestamp BIGINT NOT NULL, token TEXT NOT NULL, from_addr TEXT NOT NULL, to_addr TEXT NOT NULL, value TEXT NOT NULL,
  PRIMARY KEY (block_number, log_index));
CREATE INDEX IF NOT EXISTS transfers_token ON transfers (token, block_number);
CREATE INDEX IF NOT EXISTS transfers_from ON transfers (from_addr, block_number);
CREATE INDEX IF NOT EXISTS transfers_to ON transfers (to_addr, block_number);
CREATE TABLE IF NOT EXISTS swaps (
  block_number BIGINT NOT NULL, log_index INTEGER NOT NULL, block_hash TEXT NOT NULL, tx_hash TEXT NOT NULL,
  timestamp BIGINT NOT NULL, pool TEXT NOT NULL, protocol TEXT NOT NULL, sender TEXT NOT NULL, recipient TEXT NOT NULL,
  trader TEXT NOT NULL, amount0 TEXT NOT NULL, amount1 TEXT NOT NULL, price DOUBLE PRECISION NOT NULL,
  base_amount DOUBLE PRECISION NOT NULL, quote_volume DOUBLE PRECISION NOT NULL,
  PRIMARY KEY (block_number, log_index));
CREATE INDEX IF NOT EXISTS swaps_pool ON swaps (pool, block_number);
CREATE INDEX IF NOT EXISTS swaps_trader ON swaps (trader, block_number);
CREATE TABLE IF NOT EXISTS contract_events (
  block_number BIGINT NOT NULL, log_index INTEGER NOT NULL, block_hash TEXT NOT NULL, tx_hash TEXT NOT NULL,
  timestamp BIGINT NOT NULL, contract TEXT NOT NULL, name TEXT NOT NULL, args TEXT NOT NULL,
  PRIMARY KEY (block_number, log_index));
CREATE INDEX IF NOT EXISTS events_contract ON contract_events (contract, block_number);
CREATE TABLE IF NOT EXISTS pools (
  address TEXT PRIMARY KEY, protocol TEXT NOT NULL, token0 TEXT NOT NULL, token1 TEXT NOT NULL,
  sym0 TEXT NOT NULL, sym1 TEXT NOT NULL, dec0 INTEGER NOT NULL, dec1 INTEGER NOT NULL, base INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS reorgs (
  id BIGINT PRIMARY KEY, detected_at BIGINT NOT NULL, ancestor BIGINT NOT NULL, depth INTEGER NOT NULL,
  old_head BIGINT NOT NULL, old_hashes TEXT NOT NULL, new_hashes TEXT NOT NULL);
`;

const TRANSFER_COLS = [
  "block_number",
  "log_index",
  "block_hash",
  "tx_hash",
  "timestamp",
  "token",
  "from_addr",
  "to_addr",
  "value",
] as const;
const SWAP_COLS = [
  "block_number",
  "log_index",
  "block_hash",
  "tx_hash",
  "timestamp",
  "pool",
  "protocol",
  "sender",
  "recipient",
  "trader",
  "amount0",
  "amount1",
  "price",
  "base_amount",
  "quote_volume",
] as const;
const EVENT_COLS = [
  "block_number",
  "log_index",
  "block_hash",
  "tx_hash",
  "timestamp",
  "contract",
  "name",
  "args",
] as const;
const DATA_TABLES = ["transfers", "swaps", "contract_events"] as const;

export interface CommitBatch {
  rows: DecodedRows;
  headers: BlockHeader[];
  cursor: number;
  /** Headers below this block are no longer needed for reorg detection. */
  pruneBelow?: number;
}

export interface ListFilter {
  token?: Hex;
  pool?: Hex;
  address?: Hex;
  contract?: Hex;
}

const n = (v: unknown) => (typeof v === "string" ? Number(v) : (v as number));

/**
 * Relational store shared by SQLite and Postgres. Every write the indexer makes goes through `commit` or
 * `rollback`, each one transaction, so a crash can never leave rows without the cursor that produced them.
 */
export class Store {
  constructor(readonly db: Db) {}

  async init() {
    await this.db.exec(SCHEMA);
  }

  async close() {
    await this.db.close();
  }

  async getState(key: string): Promise<string | undefined> {
    const [r] = await this.db.all<{ value: string }>("SELECT value FROM state WHERE key = ?", [key]);
    return r?.value;
  }

  async setState(key: string, value: string, db: Db = this.db) {
    await db.exec(
      "INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      [key, value],
    );
  }

  async cursor(): Promise<number | undefined> {
    const v = await this.getState("cursor");
    return v === undefined ? undefined : Number(v);
  }

  async header(number: number): Promise<BlockHeader | undefined> {
    const [r] = await this.db.all("SELECT number, hash, parent_hash, timestamp FROM blocks WHERE number = ?", [number]);
    return r ? mapHeader(r) : undefined;
  }

  /** Stored headers, newest first. */
  async headers(limit = 1_000): Promise<BlockHeader[]> {
    const rows = await this.db.all(
      "SELECT number, hash, parent_hash, timestamp FROM blocks ORDER BY number DESC LIMIT ?",
      [limit],
    );
    return rows.map(mapHeader);
  }

  async commit(batch: CommitBatch) {
    await this.db.transaction(async (tx) => {
      await upsert(tx, "transfers", TRANSFER_COLS, batch.rows.transfers);
      await upsert(tx, "swaps", SWAP_COLS, batch.rows.swaps);
      await upsert(tx, "contract_events", EVENT_COLS, batch.rows.events);
      await upsert(
        tx,
        "blocks",
        ["number", "hash", "parent_hash", "timestamp"],
        batch.headers.map((h) => ({
          number: h.number,
          hash: h.hash,
          parent_hash: h.parentHash,
          timestamp: h.timestamp,
        })),
        "number",
      );
      if (batch.pruneBelow !== undefined) await tx.exec("DELETE FROM blocks WHERE number < ?", [batch.pruneBelow]);
      await this.setState("cursor", String(batch.cursor), tx);
    });
  }

  /** Removes everything above `ancestor` and records the reorg, atomically. */
  async rollback(ancestor: number, record: ReorgRecord) {
    await this.db.transaction(async (tx) => {
      for (const t of DATA_TABLES) await tx.exec(`DELETE FROM ${t} WHERE block_number > ?`, [ancestor]);
      await tx.exec("DELETE FROM blocks WHERE number > ?", [ancestor]);
      const [m] = await tx.all<{ m: unknown }>("SELECT MAX(id) AS m FROM reorgs");
      const id = n(m?.m ?? 0) + 1;
      await tx.exec(
        "INSERT INTO reorgs (id, detected_at, ancestor, depth, old_head, old_hashes, new_hashes) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [id, record.detected_at, record.ancestor, record.depth, record.old_head, record.old_hashes, record.new_hashes],
      );
      await this.setState("cursor", String(ancestor), tx);
    });
  }

  async reorgs(limit = 50): Promise<ReorgRecord[]> {
    const rows = await this.db.all("SELECT * FROM reorgs ORDER BY id DESC LIMIT ?", [limit]);
    return rows.map((r) => ({
      id: n(r.id),
      detected_at: n(r.detected_at),
      ancestor: n(r.ancestor),
      depth: n(r.depth),
      old_head: n(r.old_head),
      old_hashes: String(r.old_hashes),
      new_hashes: String(r.new_hashes),
    }));
  }

  async putPool(p: PoolMeta) {
    await this.db.exec(
      "INSERT INTO pools (address, protocol, token0, token1, sym0, sym1, dec0, dec1, base) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (address) DO NOTHING",
      [
        p.address,
        p.protocol,
        p.token0.address,
        p.token1.address,
        p.token0.symbol,
        p.token1.symbol,
        p.token0.decimals,
        p.token1.decimals,
        p.base,
      ],
    );
  }

  async pools(): Promise<PoolMeta[]> {
    const rows = await this.db.all("SELECT * FROM pools ORDER BY address");
    return rows.map((r) => ({
      address: r.address as Hex,
      protocol: r.protocol as PoolMeta["protocol"],
      token0: { address: r.token0 as Hex, symbol: String(r.sym0), decimals: n(r.dec0) },
      token1: { address: r.token1 as Hex, symbol: String(r.sym1), decimals: n(r.dec1) },
      base: n(r.base) === 1 ? 1 : 0,
    }));
  }

  async transfers(f: ListFilter, limit: number, cursor?: Cursor): Promise<TransferRow[]> {
    const where: string[] = [];
    const params: Param[] = [];
    if (f.token) {
      where.push("token = ?");
      params.push(f.token);
    }
    if (f.address) {
      where.push("(from_addr = ? OR to_addr = ?)");
      params.push(f.address, f.address);
    }
    keyset(where, params, cursor);
    const rows = await this.db.all(
      `SELECT * FROM transfers ${clause(where)} ORDER BY block_number DESC, log_index DESC LIMIT ?`,
      [...params, limit],
    );
    return rows.map(mapTransfer);
  }

  async swaps(f: ListFilter, limit: number, cursor?: Cursor): Promise<SwapRow[]> {
    const where: string[] = [];
    const params: Param[] = [];
    if (f.pool) {
      where.push("pool = ?");
      params.push(f.pool);
    }
    if (f.address) {
      where.push("(trader = ? OR recipient = ?)");
      params.push(f.address, f.address);
    }
    keyset(where, params, cursor);
    const rows = await this.db.all(
      `SELECT * FROM swaps ${clause(where)} ORDER BY block_number DESC, log_index DESC LIMIT ?`,
      [...params, limit],
    );
    return rows.map(mapSwap);
  }

  async events(f: ListFilter, limit: number, cursor?: Cursor): Promise<ContractEventRow[]> {
    const where: string[] = [];
    const params: Param[] = [];
    if (f.contract) {
      where.push("contract = ?");
      params.push(f.contract);
    }
    keyset(where, params, cursor);
    const rows = await this.db.all(
      `SELECT * FROM contract_events ${clause(where)} ORDER BY block_number DESC, log_index DESC LIMIT ?`,
      [...params, limit],
    );
    return rows.map((r) => ({ ...base(r), contract: r.contract as Hex, name: String(r.name), args: String(r.args) }));
  }

  /** Every swap of a pool in chain order (analytics input). */
  async allSwaps(pool: Hex): Promise<SwapRow[]> {
    const rows = await this.db.all("SELECT * FROM swaps WHERE pool = ? ORDER BY block_number, log_index", [pool]);
    return rows.map(mapSwap);
  }

  async allTransfers(token: Hex): Promise<TransferRow[]> {
    const rows = await this.db.all("SELECT * FROM transfers WHERE token = ? ORDER BY block_number, log_index", [token]);
    return rows.map(mapTransfer);
  }

  async counts(): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const t of [...DATA_TABLES, "blocks", "reorgs"]) {
      const [r] = await this.db.all<{ c: unknown }>(`SELECT COUNT(*) AS c FROM ${t}`);
      out[t] = n(r?.c ?? 0);
    }
    return out;
  }

  /** A stable digest of all derived rows; two stores that indexed the same canonical chain produce the same value. */
  async fingerprint(): Promise<string> {
    const parts: string[] = [];
    for (const t of DATA_TABLES) {
      const rows = await this.db.all(`SELECT * FROM ${t} ORDER BY block_number, log_index`);
      for (const r of rows)
        parts.push(
          `${t}|${Object.keys(r)
            .sort()
            .map((k) => `${k}=${normal(r[k])}`)
            .join(",")}`,
        );
    }
    return parts.join("\n");
  }
}

const normal = (v: unknown) => (typeof v === "number" ? String(+v.toPrecision(12)) : String(v));

function clause(where: string[]) {
  return where.length ? `WHERE ${where.join(" AND ")}` : "";
}

function keyset(where: string[], params: Param[], c?: Cursor) {
  if (!c) return;
  where.push("(block_number < ? OR (block_number = ? AND log_index < ?))");
  params.push(c.b, c.b, c.i);
}

async function upsert(
  db: Db,
  table: string,
  cols: readonly string[],
  rows: readonly object[],
  pk = "block_number, log_index",
) {
  if (rows.length === 0) return;
  const pkCols = pk.split(",").map((s) => s.trim());
  const set = cols.filter((c) => !pkCols.includes(c)).map((c) => `${c} = excluded.${c}`);
  const chunk = Math.max(1, Math.floor(900 / cols.length));
  for (let i = 0; i < rows.length; i += chunk) {
    const part = rows.slice(i, i + chunk);
    const values = part.map(() => `(${cols.map(() => "?").join(", ")})`).join(", ");
    const params = part.flatMap((r) => cols.map((c) => (r as Record<string, Param>)[c] ?? null));
    await db.exec(
      `INSERT INTO ${table} (${cols.join(", ")}) VALUES ${values} ON CONFLICT (${pk}) DO UPDATE SET ${set.join(", ")}`,
      params,
    );
  }
}

const mapHeader = (r: Record<string, unknown>): BlockHeader => ({
  number: n(r.number),
  hash: r.hash as Hex,
  parentHash: r.parent_hash as Hex,
  timestamp: n(r.timestamp),
});

const base = (r: Record<string, unknown>) => ({
  block_number: n(r.block_number),
  log_index: n(r.log_index),
  block_hash: r.block_hash as Hex,
  tx_hash: r.tx_hash as Hex,
  timestamp: n(r.timestamp),
});

const mapTransfer = (r: Record<string, unknown>): TransferRow => ({
  ...base(r),
  token: r.token as Hex,
  from_addr: r.from_addr as Hex,
  to_addr: r.to_addr as Hex,
  value: String(r.value),
});

const mapSwap = (r: Record<string, unknown>): SwapRow => ({
  ...base(r),
  pool: r.pool as Hex,
  protocol: r.protocol as SwapRow["protocol"],
  sender: r.sender as Hex,
  recipient: r.recipient as Hex,
  trader: r.trader as Hex,
  amount0: String(r.amount0),
  amount1: String(r.amount1),
  price: n(r.price),
  base_amount: n(r.base_amount),
  quote_volume: n(r.quote_volume),
});

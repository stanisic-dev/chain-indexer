import { DatabaseSync } from "node:sqlite";

export type Param = string | number | null;
export type Row = Record<string, unknown>;

/** The handful of operations the store needs. Statements use `?` placeholders; the Postgres adapter rewrites them. */
export interface Db {
  readonly dialect: "sqlite" | "postgres";
  exec(sql: string, params?: Param[]): Promise<void>;
  all<T = Row>(sql: string, params?: Param[]): Promise<T[]>;
  /** Runs `fn` atomically. Nested calls are not supported. */
  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export class SqliteDb implements Db {
  readonly dialect = "sqlite" as const;
  private readonly db: DatabaseSync;
  private readonly cache = new Map<string, ReturnType<DatabaseSync["prepare"]>>();

  constructor(path = ":memory:") {
    this.db = new DatabaseSync(path);
    if (path !== ":memory:") this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
  }

  private stmt(sql: string) {
    let s = this.cache.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      if (this.cache.size > 500) this.cache.clear();
      this.cache.set(sql, s);
    }
    return s;
  }

  async exec(sql: string, params: Param[] = []) {
    if (params.length === 0 && sql.includes(";")) this.db.exec(sql);
    else this.stmt(sql).run(...params);
  }

  async all<T = Row>(sql: string, params: Param[] = []): Promise<T[]> {
    return this.stmt(sql).all(...params) as T[];
  }

  async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const r = await fn(this);
      this.db.exec("COMMIT");
      return r;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  async close() {
    this.db.close();
  }
}

/** Anything with a pg-style `query(sql, params) → { rows }`: a `pg.Pool`, a `pg.Client` or PGlite. */
export interface PgQueryable {
  query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
}
export interface PgPoolLike extends PgQueryable {
  connect?(): Promise<PgQueryable & { release(): void }>;
  end?(): Promise<void>;
  close?(): Promise<void>;
}

const numbered = (sql: string) => {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
};

export class PostgresDb implements Db {
  readonly dialect = "postgres" as const;
  constructor(
    private readonly q: PgQueryable,
    private readonly pool?: PgPoolLike,
  ) {}

  async exec(sql: string, params: Param[] = []) {
    if (params.length === 0 && sql.includes(";")) {
      for (const part of sql
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean))
        await this.q.query(part);
      return;
    }
    await this.q.query(numbered(sql), params);
  }

  async all<T = Row>(sql: string, params: Param[] = []): Promise<T[]> {
    return (await this.q.query(numbered(sql), params)).rows as T[];
  }

  async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    // With a pool, pin one connection for the whole transaction; PGlite is a single connection already.
    const client = this.pool?.connect ? await this.pool.connect() : undefined;
    const tx = client ? new PostgresDb(client) : this;
    try {
      await tx.q.query("BEGIN");
      const r = await fn(tx);
      await tx.q.query("COMMIT");
      return r;
    } catch (e) {
      await tx.q.query("ROLLBACK");
      throw e;
    } finally {
      client?.release();
    }
  }

  async close() {
    await this.pool?.end?.();
    await this.pool?.close?.();
  }
}

/** Opens a store database from a URL: `sqlite:path`, `sqlite::memory:` or `postgres://…`. */
export async function openDb(url: string): Promise<Db> {
  if (url.startsWith("postgres://") || url.startsWith("postgresql://")) {
    const pg = await import("pg");
    const Pool = (pg.default ?? pg).Pool;
    const pool = new Pool({ connectionString: url, max: 5 });
    return new PostgresDb(pool, pool);
  }
  const path = url.replace(/^sqlite:/, "") || ":memory:";
  return new SqliteDb(path);
}

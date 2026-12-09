import {
  DecoderRegistry,
  emptyRows,
  type BlockHeader,
  type DecodeContext,
  type Decoder,
  type Hex,
  type PoolMeta,
  type RawLog,
} from "@chain-indexer/core";
import { Metrics } from "./metrics.js";
import type { Store } from "./store.js";

/** What the indexer needs from a chain. `JsonRpc` implements it over HTTP; tests implement it in memory. */
export interface ChainSource {
  blockNumber(): Promise<number>;
  /** Canonical headers for the given numbers, same order. */
  headers(numbers: readonly number[]): Promise<BlockHeader[]>;
  logs(filter: {
    fromBlock: number;
    toBlock: number;
    address?: Hex[];
    topics?: (Hex[] | null)[];
  }): Promise<(RawLog & { blockTimestamp?: number })[]>;
  txSenders?(hashes: readonly Hex[]): Promise<Map<Hex, Hex>>;
}

export interface PoolResolver {
  resolve(address: Hex): Promise<PoolMeta | undefined>;
}

export interface IndexerOptions {
  /** First block to index when the store is empty. */
  startBlock: number;
  /** Stop after this block (backfill-only runs, snapshots). */
  endBlock?: number;
  /** Blocks per step. */
  batchSize?: number;
  /** How many recent block hashes are kept to detect and unwind reorgs. Deeper reorgs are fatal. */
  reorgWindow?: number;
  /** Stay this many blocks behind the head. 0 indexes the tip and relies on reorg handling. */
  confirmations?: number;
  /** Resolve `tx.from` for swaps so traders are wallets, not routers (one extra call per transaction). */
  resolveTxSenders?: boolean;
  pools?: PoolResolver;
  metrics?: Metrics;
  log?: (msg: string, data?: Record<string, unknown>) => void;
}

export class DeepReorgError extends Error {
  constructor(
    readonly fromBlock: number,
    readonly window: number,
  ) {
    super(`reorg deeper than the ${window}-block window below block ${fromBlock}`);
    this.name = "DeepReorgError";
  }
}

/** Thrown when the data returned for a range does not hang together (a reorg happened while we were reading). */
export class InconsistentRangeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InconsistentRangeError";
  }
}

export type StepResult =
  | { kind: "indexed"; from: number; to: number; logs: number; rows: number }
  | { kind: "reorg"; ancestor: number; depth: number }
  | { kind: "idle"; head: number }
  | { kind: "retry"; reason: string }
  | { kind: "done"; cursor: number };

/**
 * Reorg-safe log indexer.
 *
 * Invariant: after every committed step the store equals "decode(canonical logs in [start, cursor])" for the chain
 * the indexer last saw. It keeps the hashes of the most recent `reorgWindow` blocks; before extending, it checks the
 * stored tip against the canonical chain and the new range's first parent hash against the stored tip. On a
 * mismatch it walks back to the newest common ancestor, deletes everything above it in one transaction and resumes.
 * Writes are upserts keyed on `(block_number, log_index)`, so replaying any range is harmless.
 */
export class Indexer {
  readonly registry: DecoderRegistry;
  readonly metrics: Metrics;
  private readonly batchSize: number;
  private readonly window: number;
  private readonly confirmations: number;
  private readonly poolCache = new Map<Hex, PoolMeta | undefined>();
  private stopped = false;

  constructor(
    private readonly chain: ChainSource,
    private readonly store: Store,
    decoders: readonly Decoder[],
    private readonly opts: IndexerOptions,
  ) {
    this.registry = new DecoderRegistry(decoders);
    this.metrics = opts.metrics ?? new Metrics();
    this.batchSize = opts.batchSize ?? 500;
    this.window = opts.reorgWindow ?? 64;
    this.confirmations = opts.confirmations ?? 0;
    this.metrics
      .describe("blocks_indexed_total", "Blocks committed")
      .describe("logs_seen_total", "Logs returned by eth_getLogs")
      .describe("rows_written_total", "Derived rows upserted, by table")
      .describe("reorgs_total", "Reorgs detected and unwound")
      .describe("reorg_depth_max", "Deepest reorg handled")
      .describe("range_retries_total", "Ranges re-read because they changed under us")
      .describe("cursor_block", "Last committed block")
      .describe("head_block", "Chain head seen")
      .describe("lag_blocks", "Head minus cursor");
  }

  stop() {
    this.stopped = true;
  }

  private log(msg: string, data?: Record<string, unknown>) {
    this.opts.log?.(msg, data);
  }

  async cursor(): Promise<number> {
    return (await this.store.cursor()) ?? this.opts.startBlock - 1;
  }

  /** One unit of work: detect a reorg, or index the next range, or report idle/done. */
  async step(): Promise<StepResult> {
    const cursor = await this.cursor();
    if (this.opts.endBlock !== undefined && cursor >= this.opts.endBlock) return { kind: "done", cursor };

    const rawHead = await this.chain.blockNumber();
    const head = rawHead - this.confirmations;
    this.metrics.set("head_block", head);
    this.metrics.set("lag_blocks", Math.max(0, head - cursor));

    // 1. Is the block we stopped at still canonical?
    const tip = await this.store.header(cursor);
    if (tip) {
      if (cursor > rawHead) return this.unwind(cursor); // the chain got shorter than our tip
      const [canon] = await this.chain.headers([cursor]);
      if (canon!.hash !== tip.hash) return this.unwind(cursor);
    }
    if (cursor >= head) return { kind: "idle", head };

    const from = cursor + 1;
    const to = Math.min(head, cursor + this.batchSize, this.opts.endBlock ?? Infinity);

    // 2. Read the range: logs first, then headers for blocks with logs and for the reorg window.
    const logs = await this.chain.logs({
      fromBlock: from,
      toBlock: to,
      topics: [this.registry.topics()],
      ...(this.registry.addresses() ? { address: this.registry.addresses()! } : {}),
    });
    this.metrics.inc("logs_seen_total", logs.length);
    // Keep `window + 1` headers: surviving a reorg that replaces `window` blocks needs the header just below them.
    const windowFrom = Math.max(from, head - this.window);
    const need = new Set<number>();
    for (let b = windowFrom; b <= to; b++) need.add(b);
    for (const l of logs) if (l.blockTimestamp === undefined) need.add(l.blockNumber);
    if (tip) need.add(from);
    const nums = [...need].sort((a, b) => a - b);
    const headers = nums.length ? await this.chain.headers(nums) : [];
    const byNum = new Map(headers.map((h) => [h.number, h]));

    // 3. Consistency: the range must extend our tip and the logs must belong to the headers we read.
    const first = byNum.get(from);
    if (tip && first && first.parentHash !== tip.hash) return this.unwind(cursor);
    try {
      checkLinked(headers);
      for (const l of logs) {
        const h = byNum.get(l.blockNumber);
        if (h && h.hash !== l.blockHash)
          throw new InconsistentRangeError(`log in ${l.blockNumber} has a stale block hash`);
      }
    } catch (e) {
      if (!(e instanceof InconsistentRangeError)) throw e;
      this.metrics.inc("range_retries_total");
      this.log("range changed while reading, retrying", { from, to, reason: e.message });
      return { kind: "retry", reason: e.message };
    }

    // 4. Decode with pool metadata and (optionally) transaction senders resolved up front.
    const ts = new Map<number, number>();
    for (const l of logs) if (l.blockTimestamp !== undefined) ts.set(l.blockNumber, l.blockTimestamp);
    for (const h of headers) ts.set(h.number, h.timestamp);
    await this.resolvePools(logs);
    const senders = await this.resolveSenders(logs);
    const ctx: DecodeContext = {
      timestamp: (b) => ts.get(b) ?? 0,
      pool: (a) => this.poolCache.get(a),
      txFrom: (h) => senders.get(h),
    };
    const rows = this.registry.decodeAll(logs, ctx, emptyRows(), (d, log, e) => {
      this.metrics.inc("decode_errors_total", 1, { decoder: d.name });
      this.log("decoder failed", { decoder: d.name, block: log.blockNumber, index: log.logIndex, error: String(e) });
    });

    // 5. Commit rows, window headers and the cursor in one transaction.
    const windowHeaders = headers.filter((h) => h.number >= windowFrom);
    await this.store.commit({ rows, headers: windowHeaders, cursor: to, pruneBelow: to - this.window });
    const written = rows.transfers.length + rows.swaps.length + rows.events.length;
    this.metrics.inc("blocks_indexed_total", to - from + 1);
    this.metrics.inc("rows_written_total", rows.transfers.length, { table: "transfers" });
    this.metrics.inc("rows_written_total", rows.swaps.length, { table: "swaps" });
    this.metrics.inc("rows_written_total", rows.events.length, { table: "contract_events" });
    this.metrics.set("cursor_block", to);
    this.metrics.set("lag_blocks", Math.max(0, head - to));
    return { kind: "indexed", from, to, logs: logs.length, rows: written };
  }

  /** Walks back from `cursor` to the newest block whose stored hash is still canonical, then rolls back to it. */
  private async unwind(cursor: number): Promise<StepResult> {
    const stored = await this.store.headers(this.window + 1);
    if (stored.length === 0) throw new DeepReorgError(cursor, this.window);
    // Blocks above the current head no longer exist (the new branch is shorter); they are orphaned by definition.
    const head = await this.chain.blockNumber();
    const comparable = stored.filter((h) => h.number <= head);
    const canon = await this.chain.headers(comparable.map((h) => h.number));
    let ancestor: BlockHeader | undefined;
    for (let i = 0; i < comparable.length; i++) {
      if (comparable[i]!.hash === canon[i]!.hash) {
        ancestor = comparable[i];
        break;
      }
    }
    if (!ancestor) throw new DeepReorgError(cursor, this.window);
    const orphaned = stored.filter((h) => h.number > ancestor.number);
    const replaced = canon.filter((h) => h.number > ancestor.number);
    const depth = cursor - ancestor.number;
    await this.store.rollback(ancestor.number, {
      detected_at: Math.floor(Date.now() / 1000),
      ancestor: ancestor.number,
      depth,
      old_head: cursor,
      old_hashes: JSON.stringify(orphaned.map((h) => [h.number, h.hash]).reverse()),
      new_hashes: JSON.stringify(replaced.map((h) => [h.number, h.hash]).reverse()),
    });
    this.metrics.inc("reorgs_total");
    this.metrics.set("reorg_depth_max", Math.max(this.metrics.get("reorg_depth_max"), depth));
    this.metrics.set("cursor_block", ancestor.number);
    this.log("reorg unwound", { ancestor: ancestor.number, depth });
    return { kind: "reorg", ancestor: ancestor.number, depth };
  }

  private async resolvePools(logs: readonly RawLog[]) {
    if (!this.opts.pools) return;
    const wanted = new Set<Hex>();
    for (const l of logs)
      if (this.registry.match(l).some((d) => d.needsPool) && !this.poolCache.has(l.address)) wanted.add(l.address);
    for (const a of wanted) this.poolCache.set(a, await this.opts.pools.resolve(a));
  }

  private async resolveSenders(logs: readonly RawLog[]): Promise<Map<Hex, Hex>> {
    if (!this.opts.resolveTxSenders || !this.chain.txSenders) return new Map();
    const hashes = [
      ...new Set(logs.filter((l) => this.registry.match(l).some((d) => d.needsPool)).map((l) => l.transactionHash)),
    ];
    return hashes.length ? this.chain.txSenders(hashes) : new Map();
  }

  /** Steps until caught up with `endBlock` (or the head when unset). */
  async backfill(onStep?: (r: StepResult) => void): Promise<number> {
    for (;;) {
      const r = await this.step();
      onStep?.(r);
      if (r.kind === "done" || r.kind === "idle") return this.cursor();
    }
  }

  /** Backfill, then follow the head forever (until `stop()`), polling every `pollMs`. */
  async run(pollMs = 2_000, onStep?: (r: StepResult) => void) {
    this.stopped = false;
    let backoff = pollMs;
    while (!this.stopped) {
      try {
        const r = await this.step();
        onStep?.(r);
        backoff = pollMs;
        if (r.kind === "done") return;
        if (r.kind === "idle") await sleep(pollMs);
      } catch (e) {
        if (e instanceof DeepReorgError) throw e;
        this.metrics.inc("step_errors_total");
        this.log("step failed", { error: String(e) });
        await sleep(backoff);
        backoff = Math.min(backoff * 2, 30_000);
      }
    }
  }
}

function checkLinked(headers: readonly BlockHeader[]) {
  for (let i = 1; i < headers.length; i++) {
    const a = headers[i - 1]!;
    const b = headers[i]!;
    if (b.number === a.number + 1 && b.parentHash !== a.hash) {
      throw new InconsistentRangeError(`block ${b.number} does not extend ${a.number}`);
    }
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

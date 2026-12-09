import type { BlockHeader, Hex, RawLog } from "@chain-indexer/core";
import type { Metrics } from "./metrics.js";

export class RpcError extends Error {
  constructor(
    message: string,
    readonly code?: number,
    readonly status?: number,
  ) {
    super(message);
    this.name = "RpcError";
  }
}

/** Token bucket: at most `rate` requests per second with a burst of `burst`. */
export class RateLimiter {
  private tokens: number;
  private last = Date.now();
  constructor(
    private readonly rate: number,
    private readonly burst = Math.max(1, rate),
    private readonly sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
  ) {
    this.tokens = burst;
  }

  async take(): Promise<void> {
    for (;;) {
      const now = Date.now();
      this.tokens = Math.min(this.burst, this.tokens + ((now - this.last) / 1000) * this.rate);
      this.last = now;
      if (this.tokens >= 1) {
        this.tokens -= 1;
        return;
      }
      await this.sleep(Math.ceil(((1 - this.tokens) / this.rate) * 1000));
    }
  }
}

export interface RpcOptions {
  url: string;
  /** Requests per second (a batch counts as one request). */
  rps?: number;
  /** Max calls packed into one JSON-RPC batch; 1 disables batching. */
  batchSize?: number;
  retries?: number;
  timeoutMs?: number;
  /** Largest block span sent to `eth_getLogs` before the client splits the range. */
  maxLogRange?: number;
  metrics?: Metrics;
  fetch?: typeof fetch;
}

interface RpcCall {
  method: string;
  params: unknown[];
}

const hexNum = (h: string) => Number.parseInt(h, 16);
const toHex = (n: number) => `0x${n.toString(16)}`;

/** Messages public endpoints use to say "range or result too large"; the client halves the range on these. */
const TOO_LARGE = /(too many|range|limit|exceed|block range|response size|max results|10000|query returned more)/i;

/**
 * A small JSON-RPC client built for public endpoints: rate limited, batched, retried with backoff, and able to
 * split `eth_getLogs` ranges the provider refuses.
 */
export class JsonRpc {
  private id = 0;
  private readonly limiter: RateLimiter;
  private readonly batchSize: number;
  private readonly retries: number;
  private readonly timeoutMs: number;
  readonly maxLogRange: number;
  private readonly f: typeof fetch;

  constructor(private readonly opts: RpcOptions) {
    this.limiter = new RateLimiter(opts.rps ?? 5);
    this.batchSize = Math.max(1, opts.batchSize ?? 20);
    this.retries = opts.retries ?? 5;
    this.timeoutMs = opts.timeoutMs ?? 20_000;
    this.maxLogRange = opts.maxLogRange ?? 2_000;
    this.f = opts.fetch ?? fetch;
  }

  async call<T>(method: string, params: unknown[] = []): Promise<T> {
    const [r] = await this.batch<T>([{ method, params }]);
    return r as T;
  }

  /** Sends calls in batches of `batchSize`, returns results in input order. */
  async batch<T>(calls: RpcCall[]): Promise<T[]> {
    const out: T[] = [];
    for (let i = 0; i < calls.length; i += this.batchSize) {
      const chunk = calls.slice(i, i + this.batchSize);
      out.push(...(await this.withRetry(() => this.send<T>(chunk))));
    }
    return out;
  }

  private async withRetry<T>(fn: () => Promise<T>): Promise<T> {
    let attempt = 0;
    for (;;) {
      try {
        return await fn();
      } catch (e) {
        const err = e as RpcError;
        const retryable = err.status === undefined || err.status === 429 || err.status >= 500 || err.code === -32005;
        if (!retryable || attempt >= this.retries || TOO_LARGE.test(err.message)) throw e;
        this.opts.metrics?.inc("rpc_retries_total");
        await new Promise((r) => setTimeout(r, Math.min(8_000, 250 * 2 ** attempt) + Math.random() * 100));
        attempt += 1;
      }
    }
  }

  private async send<T>(calls: RpcCall[]): Promise<T[]> {
    await this.limiter.take();
    const body = calls.map((c) => ({ jsonrpc: "2.0", id: ++this.id, method: c.method, params: c.params }));
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    this.opts.metrics?.inc("rpc_requests_total", calls.length);
    let res: Response;
    try {
      res = await this.f(this.opts.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body.length === 1 ? body[0] : body),
        signal: ctrl.signal,
      });
    } catch (e) {
      this.opts.metrics?.inc("rpc_errors_total");
      throw new RpcError(`network: ${(e as Error).message}`);
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      this.opts.metrics?.inc("rpc_errors_total");
      throw new RpcError(`HTTP ${res.status}`, undefined, res.status);
    }
    const json = (await res.json()) as unknown;
    const arr = (Array.isArray(json) ? json : [json]) as {
      id: number;
      result?: T;
      error?: { code: number; message: string };
    }[];
    const byId = new Map(arr.map((r) => [r.id, r]));
    return body.map((b) => {
      const r = byId.get(b.id);
      if (!r) throw new RpcError("missing response in batch");
      if (r.error) {
        this.opts.metrics?.inc("rpc_errors_total");
        throw new RpcError(r.error.message, r.error.code);
      }
      return r.result as T;
    });
  }

  async blockNumber(): Promise<number> {
    return hexNum(await this.call<string>("eth_blockNumber"));
  }

  async headers(numbers: readonly number[]): Promise<BlockHeader[]> {
    const raw = await this.batch<RawBlock | null>(
      numbers.map((n) => ({ method: "eth_getBlockByNumber", params: [toHex(n), false] })),
    );
    return raw.map((b, i) => {
      if (!b) throw new RpcError(`block ${numbers[i]} not found`);
      return parseHeader(b);
    });
  }

  async logs(filter: {
    fromBlock: number;
    toBlock: number;
    address?: Hex[];
    topics?: (Hex[] | null)[];
  }): Promise<RawLog[]> {
    const { fromBlock, toBlock } = filter;
    if (toBlock < fromBlock) return [];
    if (toBlock - fromBlock + 1 > this.maxLogRange) {
      const mid = fromBlock + this.maxLogRange - 1;
      return [
        ...(await this.logs({ ...filter, toBlock: mid })),
        ...(await this.logs({ ...filter, fromBlock: mid + 1 })),
      ];
    }
    try {
      const raw = await this.call<RawRpcLog[]>("eth_getLogs", [
        {
          fromBlock: toHex(fromBlock),
          toBlock: toHex(toBlock),
          ...(filter.address ? { address: filter.address } : {}),
          ...(filter.topics ? { topics: filter.topics } : {}),
        },
      ]);
      return raw.filter((l) => !l.removed).map(parseLog);
    } catch (e) {
      if (toBlock > fromBlock && TOO_LARGE.test((e as Error).message)) {
        this.opts.metrics?.inc("rpc_log_range_splits_total");
        const mid = Math.floor((fromBlock + toBlock) / 2);
        return [
          ...(await this.logs({ ...filter, toBlock: mid })),
          ...(await this.logs({ ...filter, fromBlock: mid + 1 })),
        ];
      }
      throw e;
    }
  }

  async ethCall(to: Hex, data: Hex, block: number | "latest" = "latest"): Promise<Hex> {
    return this.call<Hex>("eth_call", [{ to, data }, typeof block === "number" ? toHex(block) : block]);
  }

  async txSenders(hashes: readonly Hex[]): Promise<Map<Hex, Hex>> {
    const res = await this.batch<{ hash: Hex; from: Hex } | null>(
      hashes.map((h) => ({ method: "eth_getTransactionByHash", params: [h] })),
    );
    const m = new Map<Hex, Hex>();
    res.forEach((t, i) => {
      if (t) m.set(hashes[i]!, t.from.toLowerCase() as Hex);
    });
    return m;
  }
}

interface RawBlock {
  number: string;
  hash: Hex;
  parentHash: Hex;
  timestamp: string;
}
interface RawRpcLog {
  address: Hex;
  topics: Hex[];
  data: Hex;
  blockNumber: string;
  blockHash: Hex;
  transactionHash: Hex;
  logIndex: string;
  blockTimestamp?: string;
  removed?: boolean;
}

export const parseHeader = (b: RawBlock): BlockHeader => ({
  number: hexNum(b.number),
  hash: b.hash.toLowerCase() as Hex,
  parentHash: b.parentHash.toLowerCase() as Hex,
  timestamp: hexNum(b.timestamp),
});

export const parseLog = (l: RawRpcLog): RawLog & { blockTimestamp?: number } => ({
  address: l.address.toLowerCase() as Hex,
  topics: l.topics.map((t) => t.toLowerCase() as Hex),
  data: l.data,
  blockNumber: hexNum(l.blockNumber),
  blockHash: l.blockHash.toLowerCase() as Hex,
  transactionHash: l.transactionHash.toLowerCase() as Hex,
  logIndex: hexNum(l.logIndex),
  ...(l.blockTimestamp ? { blockTimestamp: hexNum(l.blockTimestamp) } : {}),
});

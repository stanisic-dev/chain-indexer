import type { Hex, PoolMeta, SwapRow } from "@chain-indexer/core/types";
import type { TokenData } from "./model.js";

interface Page<T> {
  items: T[];
  next: string | null;
}

/**
 * Reads the same picture from a running API (the docker-compose / local anvil demo). Lists are walked page by page;
 * the local chain is small, so the whole pool history fits comfortably.
 */
export class LiveSource {
  constructor(
    readonly base: string,
    private readonly fetcher: typeof fetch = (...a) => fetch(...a),
    private readonly maxRows = 20_000,
  ) {}

  private async get<T>(path: string): Promise<T> {
    const r = await this.fetcher(this.base.replace(/\/$/, "") + path);
    if (!r.ok) throw new Error(`${path} → HTTP ${r.status}`);
    return (await r.json()) as T;
  }

  async generation(): Promise<string> {
    const s = await this.get<{ cursor: number | null; lastReorg: { id: number } | null }>("/api/v1/status");
    return `${s.cursor ?? -1}.${s.lastReorg?.id ?? 0}`;
  }

  async all<T>(path: string): Promise<T[]> {
    const out: T[] = [];
    let cursor: string | null = null;
    do {
      const sep: string = path.includes("?") ? "&" : "?";
      const p: Page<T> = await this.get<Page<T>>(`${path}${sep}limit=500${cursor ? `&cursor=${cursor}` : ""}`);
      out.push(...p.items);
      cursor = p.next;
    } while (cursor && out.length < this.maxRows);
    return out;
  }

  async load(): Promise<TokenData> {
    const generation = await this.generation();
    const pools = await this.get<PoolMeta[]>("/api/v1/pools");
    const pool = pools[0];
    if (!pool) throw new Error("the indexer has not seen a pool yet");
    const base = pool.base === 0 ? pool.token0 : pool.token1;
    const quote = pool.base === 0 ? pool.token1 : pool.token0;
    const [swaps, holders, graph, status] = await Promise.all([
      this.all<SwapRow>(`/api/v1/pools/${pool.address}/swaps`),
      this.get<{ items: { address: Hex; balance: string }[] }>(`/api/v1/tokens/${base.address}/holders?limit=500`),
      this.get<{ links: { a: Hex; b: Hex; weight: number }[] }>(`/api/v1/tokens/${base.address}/graph?nodes=80`),
      this.get<{ cursor: number | null }>("/api/v1/status"),
    ]);
    swaps.reverse(); // API pages newest first; analytics want chain order
    const first = swaps[0]?.block_number ?? 0;
    return {
      mode: "live",
      chain: { id: 31337, name: "Local anvil" },
      pool,
      base,
      quote,
      swaps,
      holders: holders.items.map((h) => ({ address: h.address, balance: h.balance })),
      holdersNote: `${base.symbol} balances computed from every indexed Transfer since the token was deployed`,
      transferLinks: graph.links,
      range: { fromBlock: first, toBlock: status.cursor ?? first },
      source: this.base,
      generation,
    };
  }
}

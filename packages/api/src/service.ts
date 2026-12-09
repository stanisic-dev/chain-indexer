import {
  addressActivity,
  balancesFromTransfers,
  bubbleGraph,
  clampLimit,
  decodeCursor,
  encodeCursor,
  holderDistribution,
  ohlcFromSwaps,
  pageNewestFirst,
  rankHolders,
  topTraders,
  volumePercentile,
  whaleFeed,
  type Hex,
  type Page,
  type PoolMeta,
} from "@chain-indexer/core";
import type { Store } from "@chain-indexer/indexer";

export const INTERVALS = [60, 300, 900, 3600, 14_400, 86_400] as const;

export class BadRequest extends Error {
  readonly status = 400;
}
export class NotFound extends Error {
  readonly status = 404;
}

export const isAddress = (s: string): s is Hex => /^0x[0-9a-fA-F]{40}$/.test(s);
export function addr(s: string | undefined | null, what = "address"): Hex {
  if (!s || !isAddress(s)) throw new BadRequest(`invalid ${what}`);
  return s.toLowerCase() as Hex;
}

/**
 * Read model behind both REST and GraphQL. Lists are keyset-paginated in SQL; aggregates (holders, candles, top
 * traders) are computed from the pool's or token's rows with the same pure functions the static dashboard uses.
 */
export class ReadService {
  constructor(readonly store: Store) {}

  async status() {
    const [cursor, counts, pools, reorgs] = await Promise.all([
      this.store.cursor(),
      this.store.counts(),
      this.store.pools(),
      this.store.reorgs(1),
    ]);
    const [tip] = await this.store.headers(1);
    return {
      cursor: cursor ?? null,
      tip: tip ? { number: tip.number, hash: tip.hash, timestamp: tip.timestamp } : null,
      counts,
      pools: pools.length,
      lastReorg: reorgs[0] ?? null,
    };
  }

  /** Changes whenever the indexed data can have changed: new blocks or a rollback. Used as the cache generation. */
  async generation(): Promise<string> {
    const [cursor, reorgs] = await Promise.all([this.store.cursor(), this.store.reorgs(1)]);
    return `${cursor ?? -1}.${reorgs[0]?.id ?? 0}`;
  }

  pools() {
    return this.store.pools();
  }

  async pool(address: string): Promise<PoolMeta> {
    const a = addr(address, "pool");
    const p = (await this.store.pools()).find((x) => x.address === a);
    if (!p) throw new NotFound("unknown pool");
    return p;
  }

  async swaps(
    pool: string,
    limit?: unknown,
    after?: string | null,
  ): Promise<Page<Awaited<ReturnType<Store["swaps"]>>[number]>> {
    const p = await this.pool(pool);
    const lim = clampLimit(limit);
    const items = await this.store.swaps({ pool: p.address }, lim + 1, decodeCursor(after));
    return keysetPage(items, lim);
  }

  async transfers(token: string, limit?: unknown, after?: string | null) {
    const lim = clampLimit(limit);
    const items = await this.store.transfers({ token: addr(token, "token") }, lim + 1, decodeCursor(after));
    return keysetPage(items, lim);
  }

  async candles(pool: string, interval: number) {
    if (!INTERVALS.includes(interval as (typeof INTERVALS)[number]))
      throw new BadRequest(`interval must be one of ${INTERVALS.join(", ")}`);
    const p = await this.pool(pool);
    return ohlcFromSwaps(await this.store.allSwaps(p.address), interval);
  }

  async topTraders(pool: string, limit?: unknown) {
    const p = await this.pool(pool);
    return topTraders(await this.store.allSwaps(p.address), clampLimit(limit, 20, 200));
  }

  async whales(pool: string, min?: unknown, limit?: unknown) {
    const p = await this.pool(pool);
    const swaps = await this.store.allSwaps(p.address);
    const threshold = min !== undefined && min !== null && min !== "" ? Number(min) : volumePercentile(swaps, 0.98);
    if (!Number.isFinite(threshold) || threshold < 0) throw new BadRequest("invalid min");
    return { threshold, items: whaleFeed(swaps, threshold, clampLimit(limit, 50, 200)) };
  }

  private async decimals(token: Hex) {
    for (const p of await this.store.pools()) {
      if (p.token0.address === token) return p.token0.decimals;
      if (p.token1.address === token) return p.token1.decimals;
    }
    return 18;
  }

  async holders(token: string, limit?: unknown, after?: string | null) {
    const t = addr(token, "token");
    const ranked = rankHolders(balancesFromTransfers(await this.store.allTransfers(t), t), await this.decimals(t));
    const lim = clampLimit(limit);
    const offset = Math.max(0, Number.parseInt(after ? atob(after) : "0", 10) || 0);
    const items = ranked.slice(offset, offset + lim);
    return { total: ranked.length, items, next: offset + lim < ranked.length ? btoa(String(offset + lim)) : null };
  }

  async distribution(token: string) {
    const t = addr(token, "token");
    return holderDistribution(
      rankHolders(balancesFromTransfers(await this.store.allTransfers(t), t), await this.decimals(t)),
    );
  }

  async graph(token: string, nodes?: unknown) {
    const t = addr(token, "token");
    return bubbleGraph(await this.store.allTransfers(t), await this.decimals(t), clampLimit(nodes, 60, 200));
  }

  async activity(address: string, limit?: unknown, after?: string | null) {
    const a = addr(address);
    const lim = clampLimit(limit);
    const c = decodeCursor(after);
    // Fetch one page of each kind past the cursor, merge, then page the merged list.
    const [transfers, swaps] = await Promise.all([
      this.store.transfers({ address: a }, lim + 1, c),
      this.store.swaps({ address: a }, lim + 1, c),
    ]);
    return pageNewestFirst(addressActivity(a, transfers, swaps), lim);
  }

  reorgs(limit?: unknown) {
    return this.store.reorgs(clampLimit(limit, 20, 200));
  }

  blocks(limit?: unknown) {
    return this.store.headers(clampLimit(limit, 32, 256));
  }
}

function keysetPage<T extends { block_number: number; log_index: number }>(rows: T[], limit: number): Page<T> {
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  return {
    items,
    next: rows.length > limit && last ? encodeCursor({ b: last.block_number, i: last.log_index }) : null,
  };
}

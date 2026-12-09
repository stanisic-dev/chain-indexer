import { toUnits } from "./price.js";
import type { Hex, SwapRow, TransferRow } from "./types.js";

export const ZERO = "0x0000000000000000000000000000000000000000" as Hex;

export interface Holder {
  address: Hex;
  balance: string;
  units: number;
  share: number;
}

/**
 * Net balances from a stream of transfers. Exact (bigint) when the stream covers the token's whole history;
 * over a window it is the net flow per address, which is what the dashboard labels it as.
 */
export function balancesFromTransfers(transfers: readonly TransferRow[], token?: Hex): Map<Hex, bigint> {
  const bal = new Map<Hex, bigint>();
  for (const t of transfers) {
    if (token && t.token !== token) continue;
    const v = BigInt(t.value);
    if (t.from_addr !== ZERO) bal.set(t.from_addr, (bal.get(t.from_addr) ?? 0n) - v);
    if (t.to_addr !== ZERO) bal.set(t.to_addr, (bal.get(t.to_addr) ?? 0n) + v);
  }
  return bal;
}

export function rankHolders(bal: Map<Hex, bigint>, decimals: number): Holder[] {
  const positive = [...bal.entries()].filter(([, v]) => v > 0n);
  const total = positive.reduce((s, [, v]) => s + v, 0n);
  positive.sort((a, b) => (b[1] > a[1] ? 1 : b[1] < a[1] ? -1 : a[0] < b[0] ? -1 : 1));
  return positive.map(([address, v]) => ({
    address,
    balance: v.toString(),
    units: toUnits(v, decimals),
    share: total > 0n ? Number((v * 1_000_000n) / total) / 1_000_000 : 0,
  }));
}

export interface DistributionBucket {
  label: string;
  min: number;
  holders: number;
  units: number;
  share: number;
}

/** Groups holders into order-of-magnitude buckets (1, 10, 100, … units). */
export function holderDistribution(holders: readonly Holder[]): DistributionBucket[] {
  const total = holders.reduce((s, h) => s + h.units, 0);
  const buckets = new Map<number, DistributionBucket>();
  for (const h of holders) {
    const exp = h.units >= 1 ? Math.floor(Math.log10(h.units)) : -1;
    const min = exp < 0 ? 0 : 10 ** exp;
    const b = buckets.get(exp) ?? { label: exp < 0 ? "< 1" : `≥ ${compact(min)}`, min, holders: 0, units: 0, share: 0 };
    b.holders += 1;
    b.units += h.units;
    buckets.set(exp, b);
  }
  return [...buckets.values()]
    .sort((a, b) => a.min - b.min)
    .map((b) => ({ ...b, share: total > 0 ? b.units / total : 0 }));
}

export function compact(n: number): string {
  const a = Math.abs(n);
  if (a >= 1e9) return `${+(n / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${+(n / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `${+(n / 1e3).toFixed(2)}k`;
  if (a >= 1) return `${+n.toFixed(2)}`;
  return `${+n.toPrecision(3)}`;
}

export interface Candle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  /** Quote volume. */
  v: number;
  trades: number;
}

/** OHLC buckets from swaps (sorted by chain order inside). Empty intervals are not emitted. */
export function ohlcFromSwaps(swaps: readonly SwapRow[], intervalSec: number): Candle[] {
  if (intervalSec <= 0) throw new RangeError("interval must be positive");
  const sorted = [...swaps].filter((s) => s.price > 0 && Number.isFinite(s.price)).sort(chainOrder);
  const out: Candle[] = [];
  let cur: Candle | undefined;
  for (const s of sorted) {
    const t = Math.floor(s.timestamp / intervalSec) * intervalSec;
    if (!cur || cur.t !== t) {
      cur = { t, o: s.price, h: s.price, l: s.price, c: s.price, v: 0, trades: 0 };
      out.push(cur);
    }
    cur.h = Math.max(cur.h, s.price);
    cur.l = Math.min(cur.l, s.price);
    cur.c = s.price;
    cur.v += s.quote_volume;
    cur.trades += 1;
  }
  return out;
}

export interface Trader {
  address: Hex;
  trades: number;
  volume: number;
  /** Net base bought (+) or sold (−). */
  netBase: number;
  /** Quote spent (−) or received (+). */
  netQuote: number;
  buys: number;
  sells: number;
}

export function topTraders(swaps: readonly SwapRow[], limit = 20): Trader[] {
  const m = new Map<Hex, Trader>();
  for (const s of swaps) {
    const t = m.get(s.trader) ?? {
      address: s.trader,
      trades: 0,
      volume: 0,
      netBase: 0,
      netQuote: 0,
      buys: 0,
      sells: 0,
    };
    t.trades += 1;
    t.volume += s.quote_volume;
    t.netBase += s.base_amount;
    t.netQuote += s.base_amount > 0 ? -s.quote_volume : s.quote_volume;
    if (s.base_amount > 0) t.buys += 1;
    else t.sells += 1;
    m.set(s.trader, t);
  }
  return [...m.values()].sort((a, b) => b.volume - a.volume || (a.address < b.address ? -1 : 1)).slice(0, limit);
}

export function chainOrder(
  a: { block_number: number; log_index: number },
  b: { block_number: number; log_index: number },
) {
  return a.block_number - b.block_number || a.log_index - b.log_index;
}

export interface Whale {
  kind: "swap";
  block_number: number;
  log_index: number;
  tx_hash: Hex;
  timestamp: number;
  trader: Hex;
  side: "buy" | "sell";
  base: number;
  quote: number;
  price: number;
}

/** Swaps whose quote volume is at or above `minQuote`, newest first. */
export function whaleFeed(swaps: readonly SwapRow[], minQuote: number, limit = 50): Whale[] {
  return swaps
    .filter((s) => s.quote_volume >= minQuote)
    .sort((a, b) => chainOrder(b, a))
    .slice(0, limit)
    .map((s) => ({
      kind: "swap",
      block_number: s.block_number,
      log_index: s.log_index,
      tx_hash: s.tx_hash,
      timestamp: s.timestamp,
      trader: s.trader,
      side: s.base_amount > 0 ? "buy" : "sell",
      base: Math.abs(s.base_amount),
      quote: s.quote_volume,
      price: s.price,
    }));
}

/** The quote volume at the given percentile, used to pick a "whale" threshold that adapts to the pool. */
export function volumePercentile(swaps: readonly SwapRow[], p: number): number {
  if (swaps.length === 0) return 0;
  const v = swaps.map((s) => s.quote_volume).sort((a, b) => a - b);
  const i = Math.min(v.length - 1, Math.max(0, Math.floor(p * (v.length - 1))));
  return v[i]!;
}

export interface BubbleNode {
  address: Hex;
  volume: number;
  trades: number;
}
export interface BubbleLink {
  a: Hex;
  b: Hex;
  weight: number;
}

/**
 * Address graph for the bubble map: nodes are the busiest addresses by token flow, links join addresses that
 * sent tokens to each other. Only links between kept nodes survive.
 */
export function bubbleGraph(transfers: readonly TransferRow[], decimals: number, maxNodes = 60) {
  const vol = new Map<Hex, BubbleNode>();
  const links = new Map<string, BubbleLink>();
  for (const t of transfers) {
    const u = Math.abs(toUnits(BigInt(t.value), decimals));
    for (const a of [t.from_addr, t.to_addr]) {
      if (a === ZERO) continue;
      const n = vol.get(a) ?? { address: a, volume: 0, trades: 0 };
      n.volume += u;
      n.trades += 1;
      vol.set(a, n);
    }
    if (t.from_addr === ZERO || t.to_addr === ZERO || t.from_addr === t.to_addr) continue;
    const [a, b] = t.from_addr < t.to_addr ? [t.from_addr, t.to_addr] : [t.to_addr, t.from_addr];
    const k = `${a}-${b}`;
    const l = links.get(k) ?? { a, b, weight: 0 };
    l.weight += u;
    links.set(k, l);
  }
  const nodes = [...vol.values()]
    .sort((x, y) => y.volume - x.volume || (x.address < y.address ? -1 : 1))
    .slice(0, maxNodes);
  const keep = new Set(nodes.map((n) => n.address));
  return { nodes, links: [...links.values()].filter((l) => keep.has(l.a) && keep.has(l.b)) };
}

export interface ActivityItem {
  kind: "transfer-in" | "transfer-out" | "swap";
  block_number: number;
  log_index: number;
  tx_hash: Hex;
  timestamp: number;
  counterparty: Hex;
  amount: string;
}

export function addressActivity(
  address: Hex,
  transfers: readonly TransferRow[],
  swaps: readonly SwapRow[],
): ActivityItem[] {
  const a = address.toLowerCase() as Hex;
  const items: ActivityItem[] = [];
  for (const t of transfers) {
    if (t.to_addr === a) items.push({ kind: "transfer-in", ...pick(t), counterparty: t.from_addr, amount: t.value });
    else if (t.from_addr === a)
      items.push({ kind: "transfer-out", ...pick(t), counterparty: t.to_addr, amount: t.value });
  }
  for (const s of swaps) {
    if (s.trader === a || s.recipient === a)
      items.push({ kind: "swap", ...pick(s), counterparty: s.pool, amount: String(s.base_amount) });
  }
  return items.sort((x, y) => chainOrder(y, x));
}

const pick = (r: { block_number: number; log_index: number; tx_hash: Hex; timestamp: number }) => ({
  block_number: r.block_number,
  log_index: r.log_index,
  tx_hash: r.tx_hash,
  timestamp: r.timestamp,
});

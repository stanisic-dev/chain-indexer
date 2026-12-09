import {
  holderDistribution,
  ohlcFromSwaps,
  rankHolders,
  topTraders,
  volumePercentile,
  whaleFeed,
  type Candle,
} from "@chain-indexer/core/analytics";
import type { Hex, SwapRow } from "@chain-indexer/core/types";
import type { TokenData } from "./model.js";

export interface Summary {
  last: number;
  first: number;
  change: number;
  high: number;
  low: number;
  volume: number;
  swaps: number;
  traders: number;
  hours: number;
}

export function summarize(swaps: readonly SwapRow[]): Summary {
  if (swaps.length === 0)
    return { last: 0, first: 0, change: 0, high: 0, low: 0, volume: 0, swaps: 0, traders: 0, hours: 0 };
  let high = -Infinity;
  let low = Infinity;
  let volume = 0;
  const traders = new Set<Hex>();
  for (const s of swaps) {
    high = Math.max(high, s.price);
    low = Math.min(low, s.price);
    volume += s.quote_volume;
    traders.add(s.trader);
  }
  const first = swaps[0]!.price;
  const last = swaps[swaps.length - 1]!.price;
  const hours = (swaps[swaps.length - 1]!.timestamp - swaps[0]!.timestamp) / 3600;
  return {
    last,
    first,
    change: first ? last / first - 1 : 0,
    high,
    low,
    volume,
    swaps: swaps.length,
    traders: traders.size,
    hours,
  };
}

/** Picks the candle interval that gives roughly `target` candles over the data's time span. */
export function autoInterval(swaps: readonly SwapRow[], options: readonly number[], target = 90): number {
  if (swaps.length < 2) return options[0]!;
  const span = swaps[swaps.length - 1]!.timestamp - swaps[0]!.timestamp;
  return options.reduce(
    (best, o) => (Math.abs(span / o - target) < Math.abs(span / best - target) ? o : best),
    options[0]!,
  );
}

export function candles(d: TokenData, interval: number): Candle[] {
  return ohlcFromSwaps(d.swaps, interval);
}

export function holders(d: TokenData) {
  const bal = new Map(d.holders.map((h) => [h.address, BigInt(h.balance)] as const));
  const ranked = rankHolders(bal, d.base.decimals);
  return { ranked, distribution: holderDistribution(ranked) };
}

/**
 * Swaps in the top `topShare` by quote volume. A young pool (the local demo) has few swaps, so the threshold is
 * lowered until at least `minItems` show, and the feed says so.
 */
export function whales(d: TokenData, topShare: number, limit = 40, minItems = 8) {
  const pct = volumePercentile(d.swaps, 1 - topShare);
  const sorted = d.swaps.map((s) => s.quote_volume).sort((a, b) => b - a);
  const floor = sorted[Math.min(minItems, sorted.length) - 1] ?? 0;
  const threshold = Math.min(pct, floor);
  return { threshold, widened: threshold < pct, items: whaleFeed(d.swaps, threshold, limit) };
}

export const traders = (d: TokenData, limit = 12) => topTraders(d.swaps, limit);

export interface GraphNode {
  id: Hex;
  kind: "trader" | "router";
  volume: number;
  net: number;
  trades: number;
}
export interface GraphLink {
  a: Hex;
  b: Hex;
  weight: number;
}

/**
 * Bubble-map graph: the busiest traders (sized by volume, coloured by net direction) linked to the routers they
 * traded through, plus any transfer links between kept addresses.
 */
export function bubbleData(d: TokenData, maxTraders = 48, maxRouters = 8): { nodes: GraphNode[]; links: GraphLink[] } {
  const t = topTraders(d.swaps, maxTraders);
  const keep = new Set(t.map((x) => x.address));
  const routerVol = new Map<Hex, number>();
  const pair = new Map<string, GraphLink>();
  for (const s of d.swaps) {
    if (!keep.has(s.trader) || s.sender === s.trader || s.sender === d.pool.address) continue;
    routerVol.set(s.sender, (routerVol.get(s.sender) ?? 0) + s.quote_volume);
    const k = `${s.trader}|${s.sender}`;
    const l = pair.get(k) ?? { a: s.trader, b: s.sender, weight: 0 };
    l.weight += s.quote_volume;
    pair.set(k, l);
  }
  const routers = [...routerVol.entries()].sort((a, b) => b[1] - a[1]).slice(0, maxRouters);
  const routerSet = new Set(routers.map(([r]) => r));
  const nodes: GraphNode[] = [
    ...t
      .filter((x) => !routerSet.has(x.address))
      .map((x) => ({ id: x.address, kind: "trader" as const, volume: x.volume, net: x.netBase, trades: x.trades })),
    ...routers.map(([id, volume]) => ({ id, kind: "router" as const, volume, net: 0, trades: 0 })),
  ];
  const ids = new Set(nodes.map((n) => n.id));
  const links = [...pair.values(), ...d.transferLinks].filter((l) => ids.has(l.a) && ids.has(l.b) && l.a !== l.b);
  return { nodes, links };
}

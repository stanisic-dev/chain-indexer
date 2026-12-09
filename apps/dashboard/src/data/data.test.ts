import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { autoInterval, bubbleData, candles, holders, summarize, traders, whales } from "./derive.js";
import { ago, intervalLabel, money, pct, price, priceShort, short, span, utc } from "./format.js";
import { layoutBubbles, radius } from "./layout.js";
import { LiveSource } from "./live.js";
import type { SnapshotFile } from "./model.js";
import { loadSnapshot, parseSnapshot } from "./snapshot.js";
import { lanes, validateTrace, type Trace } from "./trace.js";

const dir = new URL("../../public/data/", import.meta.url);
const file = JSON.parse(readFileSync(new URL("snapshot.json", dir), "utf8")) as SnapshotFile;
const trace = JSON.parse(readFileSync(new URL("reorg-trace.json", dir), "utf8")) as Trace;

describe("snapshot", () => {
  const d = parseSnapshot(file);

  it("expands every swap with interned addresses in chain order", () => {
    expect(d.swaps.length).toBe(file.swaps.length);
    for (let i = 1; i < d.swaps.length; i++) {
      const a = d.swaps[i - 1]!;
      const b = d.swaps[i]!;
      expect(a.block_number < b.block_number || (a.block_number === b.block_number && a.log_index < b.log_index)).toBe(
        true,
      );
    }
    expect(d.swaps.every((s) => /^0x[0-9a-f]{40}$/.test(s.trader))).toBe(true);
  });

  it("stays small enough to ship as a static file", () => {
    expect(readFileSync(new URL("snapshot.json", dir)).length).toBeLessThan(5 * 1024 * 1024);
  });

  it("rejects unknown versions and dangling address references", () => {
    expect(() => parseSnapshot({ ...file, version: 2 as 1 })).toThrow(/version/);
    expect(() => parseSnapshot({ ...file, swaps: [[1, 0, 1, 99_999, 0, 1, 1, 1, "0x"]] })).toThrow(/missing address/);
  });

  it("loads through fetch and reports HTTP errors", async () => {
    const ok = (async () => new Response(JSON.stringify(file))) as unknown as typeof fetch;
    expect((await loadSnapshot("x", ok)).swaps.length).toBe(file.swaps.length);
    const bad = (async () => new Response("", { status: 404 })) as unknown as typeof fetch;
    await expect(loadSnapshot("x", bad)).rejects.toThrow(/404/);
  });

  it("derives the token page from the data", () => {
    const s = summarize(d.swaps);
    expect(s.swaps).toBe(d.swaps.length);
    expect(s.high).toBeGreaterThanOrEqual(s.last);
    expect(s.low).toBeLessThanOrEqual(s.last);
    expect(summarize([]).swaps).toBe(0);
    const iv = autoInterval(d.swaps, [60, 300, 900, 3600, 14_400], 90);
    const cs = candles(d, iv);
    expect(cs.length).toBeGreaterThan(20);
    expect(cs.reduce((v, c) => v + c.v, 0)).toBeCloseTo(s.volume, 3);
    expect(autoInterval([], [60, 300])).toBe(60);
    const hs = holders(d);
    expect(hs.ranked.length).toBeGreaterThan(0);
    const w = whales(d, 0.03, 10);
    expect(w.items.length).toBeLessThanOrEqual(10);
    expect(w.items.every((x) => x.quote >= w.threshold)).toBe(true);
    expect(w.widened).toBe(false);
    const young = { ...d, swaps: d.swaps.slice(0, 20) };
    const y = whales(young, 0.01, 40, 8);
    expect(y.widened).toBe(true);
    expect(y.items.length).toBeGreaterThanOrEqual(8);
    expect(traders(d, 5).length).toBe(5);
    const g = bubbleData(d, 30, 6);
    const ids = new Set(g.nodes.map((n) => n.id));
    expect(g.links.every((l) => ids.has(l.a) && ids.has(l.b))).toBe(true);
    expect(g.nodes.filter((n) => n.kind === "router").length).toBeLessThanOrEqual(6);
  });
});

describe("bubble layout", () => {
  it("is deterministic, keeps bubbles in the box and never overlaps them", () => {
    const nodes = Array.from({ length: 40 }, (_, i) => ({ id: `n${i}`, r: radius(100 - i * 2, 100, 6, 30) }));
    const links = nodes.slice(1).map((n, i) => ({ a: nodes[i % 5]!.id, b: n.id, weight: 1 + (i % 7) }));
    const a = layoutBubbles(nodes, links, 800, 420);
    expect(layoutBubbles(nodes, links, 800, 420)).toEqual(a);
    for (const n of a) {
      expect(n.x - n.r).toBeGreaterThanOrEqual(-0.5);
      expect(n.x + n.r).toBeLessThanOrEqual(800.5);
      expect(n.y - n.r).toBeGreaterThanOrEqual(-0.5);
      expect(n.y + n.r).toBeLessThanOrEqual(420.5);
    }
    for (let i = 0; i < a.length; i++)
      for (let j = i + 1; j < a.length; j++) {
        const p = a[i]!;
        const q = a[j]!;
        expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeGreaterThan((p.r + q.r) * 0.98);
      }
  });
});

describe("format", () => {
  it("formats prices, money, percentages and times", () => {
    expect(short("0x1234567890abcdef1234567890abcdef12345678")).toBe("0x1234…5678");
    expect(price(1234.5678)).toMatch(/1,234\.5/);
    expect(price(0.000012345)).toMatch(/0\.0000123/);
    expect(money(1_500_000, "USDC")).toBe("1.5M USDC");
    expect(pct(0.0123)).toBe("+1.23%");
    expect(pct(-0.5)).toBe("-50.00%");
    expect(ago(1000, 1030)).toMatch(/s ago/);
    expect(ago(1000, 1000 + 7200)).toMatch(/h ago/);
    expect(utc(0)).toBe("01-01 00:00");
    expect(intervalLabel(60)).toBe("1m");
    expect(intervalLabel(14_400)).toBe("4h");
    expect(priceShort(1559.69)).toBe("1,560");
    expect(priceShort(2.5)).toBe("2.5000");
    expect(span(0.005)).toBe("18 s");
    expect(span(0.3)).toBe("18 min");
    expect(span(5.24)).toBe("5.2 h");
    expect(span(119.4)).toBe("119 h");
  });
});

describe("reorg trace", () => {
  const t = validateTrace(trace);

  it("was recorded across at least one fork and ends consistent", () => {
    const kinds = t.frames.map((f) => f.kind);
    expect(kinds.filter((k) => k === "rollback").length).toBeGreaterThanOrEqual(2);
    const last = t.frames.at(-1)!;
    const chain = new Map(last.chain.map((b) => [b.n, b.h]));
    expect(last.stored.filter((b) => chain.has(b.n)).every((b) => chain.get(b.n) === b.h)).toBe(true);
    expect(() => validateTrace({ version: 1, frames: [] })).toThrow();
  });

  it("marks stale stored blocks on the detect frame and none once idle", () => {
    const i = t.frames.findIndex((f) => f.kind === "detect");
    const L = lanes(t.frames[i]!, 12, t.frames[i - 1]);
    expect(L.store.some((c) => c.state === "stale")).toBe(true);
    expect(L.orphan.some((c) => c.state === "orphan")).toBe(true);
    const idle = t.frames.at(-1)!;
    const M = lanes(idle, 12);
    expect(M.store.some((c) => c.state === "stale")).toBe(false);
    expect(M.store.filter((c) => c.cursor).length).toBe(1);
    expect(M.nums.length).toBe(12);
  });
});

describe("live source", () => {
  it("walks pages and assembles token data from the API", async () => {
    const pool = {
      address: "0x00000000000000000000000000000000000000aa",
      protocol: "uniswap-v3",
      base: 0,
      token0: { address: "0x00000000000000000000000000000000000000b0", symbol: "DEMO", decimals: 18 },
      token1: { address: "0x00000000000000000000000000000000000000b1", symbol: "dUSD", decimals: 6 },
    };
    const swap = (n: number) => ({
      block_number: n,
      log_index: 0,
      trader: "0x01",
      price: 2,
      quote_volume: 1,
      timestamp: n,
    });
    const routes: Record<string, unknown> = {
      "/api/v1/status": { cursor: 9, lastReorg: { id: 2 } },
      "/api/v1/pools": [pool],
      [`/api/v1/pools/${pool.address}/swaps?limit=500`]: { items: [swap(9), swap(8)], next: "c1" },
      [`/api/v1/pools/${pool.address}/swaps?limit=500&cursor=c1`]: { items: [swap(7)], next: null },
      [`/api/v1/tokens/${pool.token0.address}/holders?limit=500`]: { items: [{ address: "0x01", balance: "5" }] },
      [`/api/v1/tokens/${pool.token0.address}/graph?nodes=80`]: { links: [] },
    };
    const fetcher = (async (u: string) => {
      const path = u.replace("http://api", "");
      return path in routes ? new Response(JSON.stringify(routes[path])) : new Response("", { status: 404 });
    }) as unknown as typeof fetch;
    const src = new LiveSource("http://api/", fetcher);
    expect(await src.generation()).toBe("9.2");
    const d = await src.load();
    expect(d.swaps.map((s) => s.block_number)).toEqual([7, 8, 9]);
    expect(d.base.symbol).toBe("DEMO");
    expect(d.range).toEqual({ fromBlock: 7, toBlock: 9 });
    await expect(new LiveSource("http://other", fetcher).generation()).rejects.toThrow(/404/);
  });
});

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  addressActivity,
  balancesFromTransfers,
  bubbleGraph,
  compact,
  holderDistribution,
  ohlcFromSwaps,
  rankHolders,
  topTraders,
  volumePercentile,
  whaleFeed,
  ZERO,
} from "../src/analytics.js";
import type { Hex, SwapRow, TransferRow } from "../src/types.js";

const A = (i: number) => `0x${i.toString(16).padStart(40, "0")}` as Hex;
const T = A(0xaa);

const transfer = (b: number, i: number, from: Hex, to: Hex, value: bigint): TransferRow => ({
  block_number: b,
  log_index: i,
  block_hash: "0x1",
  tx_hash: `0x${b}${i}` as Hex,
  timestamp: 1000 + b * 2,
  token: T,
  from_addr: from,
  to_addr: to,
  value: value.toString(),
});

const swap = (b: number, i: number, price: number, base: number, trader = A(1)): SwapRow => ({
  block_number: b,
  log_index: i,
  block_hash: "0x1",
  tx_hash: `0x${b}${i}` as Hex,
  timestamp: 1000 + b * 2,
  pool: A(0xbb),
  protocol: "uniswap-v3",
  sender: A(9),
  recipient: trader,
  trader,
  amount0: "0",
  amount1: "0",
  price,
  base_amount: base,
  quote_volume: Math.abs(base * price),
});

describe("holders", () => {
  it("nets transfers into balances and ignores mints/burns as counterparties", () => {
    const bal = balancesFromTransfers([
      transfer(1, 0, ZERO, A(1), 100n),
      transfer(2, 0, A(1), A(2), 40n),
      transfer(3, 0, A(2), ZERO, 10n),
    ]);
    expect(bal.get(A(1))).toBe(60n);
    expect(bal.get(A(2))).toBe(30n);
    expect(bal.has(ZERO)).toBe(false);
  });

  it("filters by token", () => {
    const other = { ...transfer(1, 1, ZERO, A(3), 5n), token: A(0xcc) };
    expect(balancesFromTransfers([other], T).size).toBe(0);
  });

  it("conserves supply: mints minus burns equals the sum of balances (property)", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            from: fc.integer({ min: 0, max: 5 }),
            to: fc.integer({ min: 0, max: 5 }),
            v: fc.bigInt({ min: 0n, max: 10n ** 24n }),
          }),
        ),
        (moves) => {
          const rows = moves.map((m, i) =>
            transfer(i, 0, m.from === 0 ? ZERO : A(m.from), m.to === 0 ? ZERO : A(m.to), m.v),
          );
          const bal = balancesFromTransfers(rows);
          const sum = [...bal.values()].reduce((s, v) => s + v, 0n);
          const minted = rows
            .filter((r) => r.from_addr === ZERO && r.to_addr !== ZERO)
            .reduce((s, r) => s + BigInt(r.value), 0n);
          const burned = rows
            .filter((r) => r.to_addr === ZERO && r.from_addr !== ZERO)
            .reduce((s, r) => s + BigInt(r.value), 0n);
          expect(sum).toBe(minted - burned);
        },
      ),
    );
  });

  it("ranks positive balances with shares that add up to 1", () => {
    const h = rankHolders(
      new Map([
        [A(1), 3n * 10n ** 18n],
        [A(2), 10n ** 18n],
        [A(3), -5n],
        [A(4), 10n ** 18n],
      ]),
      18,
    );
    expect(h.map((x) => x.address)).toEqual([A(1), A(2), A(4)]);
    expect(h[0]!.units).toBe(3);
    expect(h.reduce((s, x) => s + x.share, 0)).toBeCloseTo(1, 5);
    expect(rankHolders(new Map(), 18)).toEqual([]);
  });

  it("buckets holders by order of magnitude", () => {
    const d = holderDistribution([
      { address: A(1), balance: "0", units: 0.5, share: 0 },
      { address: A(2), balance: "0", units: 5, share: 0 },
      { address: A(3), balance: "0", units: 50, share: 0 },
      { address: A(4), balance: "0", units: 70, share: 0 },
      { address: A(5), balance: "0", units: 2_000_000, share: 0 },
    ]);
    expect(d.map((b) => b.label)).toEqual(["< 1", "≥ 1", "≥ 10", "≥ 1M"]);
    expect(d[2]!.holders).toBe(2);
    expect(d.reduce((s, b) => s + b.share, 0)).toBeCloseTo(1, 6);
  });

  it("formats compact numbers", () => {
    expect(compact(1_500_000_000)).toBe("1.5B");
    expect(compact(2_500_000)).toBe("2.5M");
    expect(compact(1234)).toBe("1.23k");
    expect(compact(12.345)).toBe("12.35");
    expect(compact(0.000123456)).toBe("0.000123");
  });
});

describe("OHLC", () => {
  it("buckets swaps by interval in chain order", () => {
    const c = ohlcFromSwaps([swap(3, 0, 12, 1), swap(1, 0, 10, 1), swap(2, 0, 9, -1), swap(40, 0, 11, 2)], 60);
    expect(c).toHaveLength(2);
    expect(c[0]).toMatchObject({ t: 960, o: 10, h: 12, l: 9, c: 12, trades: 3 });
    expect(c[0]!.v).toBeCloseTo(31);
    expect(c[1]).toMatchObject({ t: 1080, o: 11, c: 11, trades: 1 });
  });

  it("skips non-positive prices and rejects a zero interval", () => {
    expect(ohlcFromSwaps([swap(1, 0, 0, 1)], 60)).toEqual([]);
    expect(() => ohlcFromSwaps([], 0)).toThrow(RangeError);
  });

  it("high ≥ max(open, close) ≥ min(open, close) ≥ low and volume adds up (property)", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            b: fc.integer({ min: 0, max: 500 }),
            p: fc.double({ min: 0.01, max: 1e4, noNaN: true }),
            q: fc.double({ min: -100, max: 100, noNaN: true }),
          }),
          { minLength: 1 },
        ),
        (xs) => {
          const swaps = xs.map((x, i) => swap(x.b, i, x.p, x.q));
          const candles = ohlcFromSwaps(swaps, 30);
          for (const k of candles) {
            expect(k.h).toBeGreaterThanOrEqual(Math.max(k.o, k.c));
            expect(Math.min(k.o, k.c)).toBeGreaterThanOrEqual(k.l);
          }
          expect(candles.reduce((s, k) => s + k.trades, 0)).toBe(swaps.length);
          const v = swaps.reduce((s, x) => s + x.quote_volume, 0);
          expect(candles.reduce((s, k) => s + k.v, 0)).toBeCloseTo(v, 3);
        },
      ),
    );
  });
});

describe("traders, whales, graph, activity", () => {
  it("ranks traders by quote volume with buy/sell counts and net flows", () => {
    const t = topTraders([swap(1, 0, 10, 2, A(1)), swap(2, 0, 10, -1, A(1)), swap(3, 0, 10, 5, A(2))]);
    expect(t[0]).toMatchObject({ address: A(2), trades: 1, volume: 50, buys: 1, netBase: 5, netQuote: -50 });
    expect(t[1]).toMatchObject({ address: A(1), trades: 2, buys: 1, sells: 1, netBase: 1, netQuote: -10 });
    expect(topTraders([swap(1, 0, 1, 1)], 0)).toEqual([]);
  });

  it("feeds whales newest first above a threshold", () => {
    const s = [swap(1, 0, 10, 100), swap(2, 0, 10, -1), swap(3, 0, 10, -50)];
    const w = whaleFeed(s, 400);
    expect(w.map((x) => x.block_number)).toEqual([3, 1]);
    expect(w[0]).toMatchObject({ side: "sell", base: 50, quote: 500 });
    expect(volumePercentile(s, 0.5)).toBe(500);
    expect(volumePercentile([], 0.9)).toBe(0);
  });

  it("builds a bubble graph with only kept nodes in links", () => {
    const g = bubbleGraph(
      [
        transfer(1, 0, ZERO, A(1), 10n ** 18n),
        transfer(2, 0, A(1), A(2), 5n * 10n ** 17n),
        transfer(3, 0, A(2), A(3), 10n ** 17n),
        transfer(4, 0, A(3), A(3), 1n),
      ],
      18,
      2,
    );
    expect(g.nodes.map((n) => n.address)).toEqual([A(1), A(2)]);
    expect(g.links).toEqual([{ a: A(1), b: A(2), weight: 0.5 }]);
  });

  it("lists an address's transfers and swaps newest first", () => {
    const items = addressActivity(
      A(1),
      [transfer(1, 0, ZERO, A(1), 5n), transfer(2, 0, A(1), A(2), 1n), transfer(3, 0, A(4), A(5), 1n)],
      [swap(4, 0, 2, 1, A(1))],
    );
    expect(items.map((i) => i.kind)).toEqual(["swap", "transfer-out", "transfer-in"]);
    expect(items[1]!.counterparty).toBe(A(2));
  });
});

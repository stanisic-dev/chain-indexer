import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { clampLimit, decodeCursor, encodeCursor, pageNewestFirst } from "../src/cursor.js";

describe("cursor pagination", () => {
  it("round-trips cursors and rejects garbage", () => {
    fc.assert(
      fc.property(fc.nat(), fc.nat(), (b, i) => {
        expect(decodeCursor(encodeCursor({ b, i }))).toEqual({ b, i });
      }),
    );
    expect(decodeCursor("not-base64!!")).toBeUndefined();
    expect(decodeCursor(btoa("1:x"))).toBeUndefined();
    expect(decodeCursor(undefined)).toBeUndefined();
  });

  it("walks every row exactly once whatever the page size (property)", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.tuple(fc.integer({ min: 0, max: 50 }), fc.integer({ min: 0, max: 5 })), {
          selector: (x) => `${x[0]}:${x[1]}`,
        }),
        fc.integer({ min: 1, max: 7 }),
        (keys, limit) => {
          const rows = keys
            .map(([b, i]) => ({ block_number: b, log_index: i }))
            .sort((x, y) => y.block_number - x.block_number || y.log_index - x.log_index);
          const seen: typeof rows = [];
          let next: string | null | undefined;
          for (let guard = 0; guard < 1000; guard++) {
            const p = pageNewestFirst(rows, limit, decodeCursor(next));
            seen.push(...p.items);
            next = p.next;
            if (!next) break;
          }
          expect(seen).toEqual(rows);
        },
      ),
    );
  });

  it("returns nothing past the end", () => {
    expect(pageNewestFirst([{ block_number: 5, log_index: 0 }], 10, { b: 1, i: 0 })).toEqual({ items: [], next: null });
  });

  it("clamps limits", () => {
    expect(clampLimit("20")).toBe(20);
    expect(clampLimit("-1")).toBe(50);
    expect(clampLimit("abc", 10)).toBe(10);
    expect(clampLimit(10_000)).toBe(500);
    expect(clampLimit(undefined)).toBe(50);
  });
});

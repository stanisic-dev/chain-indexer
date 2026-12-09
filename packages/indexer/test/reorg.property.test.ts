import { PGlite } from "@electric-sql/pglite";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { PostgresDb } from "../src/db.js";
import { DeepReorgError } from "../src/indexer.js";
import { Store } from "../src/store.js";
import { FakeChain } from "./fake-chain.js";
import { assertCanonical, drain, makeIndexer, sqliteStore } from "./helpers.js";

type Op = { t: "mine"; n: number } | { t: "reorg"; depth: number; len: number } | { t: "step"; n: number };

const op: fc.Arbitrary<Op> = fc.oneof(
  { arbitrary: fc.record({ t: fc.constant("mine" as const), n: fc.integer({ min: 1, max: 8 }) }), weight: 3 },
  {
    arbitrary: fc.record({
      t: fc.constant("reorg" as const),
      depth: fc.integer({ min: 1, max: 12 }),
      len: fc.integer({ min: 1, max: 14 }),
    }),
    weight: 2,
  },
  { arbitrary: fc.record({ t: fc.constant("step" as const), n: fc.integer({ min: 1, max: 6 }) }), weight: 4 },
);

const WINDOW = 16;

/**
 * Plays `ops` against a fake chain. A reorg is skipped when, together with the forks since the indexer last looked at
 * the chain, it would move the common ancestor below `head − window` for a head the indexer has seen: that is a deep
 * reorg, which the indexer must refuse rather than repair (covered by its own test below).
 */
async function play(seed: number, ops: Op[], store: Store) {
  const chain = new FakeChain(seed);
  chain.mine(10);
  const ix = makeIndexer(chain, store, { batchSize: 5, reorgWindow: WINDOW });
  let floor = 0; // lowest ancestor the stored headers are guaranteed to reach
  for (const o of ops) {
    if (o.t === "mine") chain.mine(o.n);
    else if (o.t === "reorg") {
      const depth = Math.min(o.depth, chain.head - 1);
      if (chain.head - depth < floor) continue;
      chain.reorg(depth, o.len);
    } else
      for (let i = 0; i < o.n; i++) {
        floor = Math.max(floor, chain.head - WINDOW);
        const r = await ix.step();
        // After every step that wrote something, every row must be on the canonical chain.
        if (r.kind !== "retry") await assertCanonical(chain, store);
      }
  }
  await drain(ix);
  await assertCanonical(chain, store);
  const fresh = await sqliteStore();
  await drain(makeIndexer(chain, fresh, { batchSize: 13 }));
  expect(await store.fingerprint()).toBe(await fresh.fingerprint());
  expect(await store.cursor()).toBe(chain.head);
}

describe("reorg properties", () => {
  it("regression: two forks between steps that together replace exactly `window` blocks", async () => {
    // Found by fast-check (seed 690294695): a cumulative 16-block reorg needs the header just below the window.
    await play(
      1,
      [
        { t: "mine", n: 2 },
        { t: "mine", n: 5 },
        { t: "step", n: 1 },
        { t: "reorg", depth: 8, len: 1 },
        { t: "reorg", depth: 9, len: 1 },
      ],
      await sqliteStore(),
    );
  });

  it("refuses a reorg one block deeper than the window instead of guessing", async () => {
    const chain = new FakeChain(7);
    chain.mine(18);
    const store = await sqliteStore();
    const ix = makeIndexer(chain, store, { batchSize: 5, reorgWindow: WINDOW });
    await ix.step(); // indexes 1..5 while the head is 18, so headers from block 2 are kept
    chain.reorg(6, 1);
    chain.reorg(12, 1); // ancestor is now block 1: 17 blocks below the head the indexer saw
    await expect(ix.step()).rejects.toBeInstanceOf(DeepReorgError);
  });

  it("SQLite: any sequence of mines, reorgs (≤ window) and steps converges to a fresh re-index", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 1e6 }),
        fc.array(op, { minLength: 1, maxLength: 25 }),
        async (seed, ops) => {
          await play(seed, ops, await sqliteStore());
        },
      ),
      { numRuns: 120 },
    );
  });

  it("Postgres (PGlite): the same property holds on the Postgres dialect", async () => {
    const pg = new PGlite();
    let run = 0;
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 1e6 }),
        fc.array(op, { minLength: 1, maxLength: 15 }),
        async (seed, ops) => {
          // One PGlite instance, a fresh schema per run keeps this fast.
          const schema = `r${run++}`;
          await pg.exec(`CREATE SCHEMA ${schema}; SET search_path TO ${schema}`);
          const store = new Store(new PostgresDb(pg));
          await store.init();
          await play(seed, ops, store);
        },
      ),
      { numRuns: 25 },
    );
    await pg.close();
  }, 120_000);
});

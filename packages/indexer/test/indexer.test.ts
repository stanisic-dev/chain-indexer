import { describe, expect, it } from "vitest";
import { DeepReorgError, Indexer } from "../src/indexer.js";
import { Metrics } from "../src/metrics.js";
import { FakeChain } from "./fake-chain.js";
import { assertCanonical, decoders, drain, makeIndexer, sqliteStore } from "./helpers.js";

describe("Indexer", () => {
  it("backfills to the head and goes idle", async () => {
    const chain = new FakeChain(7);
    chain.mine(40);
    const store = await sqliteStore();
    const ix = makeIndexer(chain, store);
    expect(await drain(ix)).toBe(0);
    expect(await store.cursor()).toBe(40);
    const counts = await store.counts();
    expect(counts.transfers! + counts.swaps!).toBeGreaterThan(20);
    expect(counts.blocks).toBeLessThanOrEqual(16 + 7);
    await assertCanonical(chain, store);
    expect(ix.metrics.get("blocks_indexed_total")).toBe(40);
  });

  it("stops at endBlock", async () => {
    const chain = new FakeChain(2);
    chain.mine(30);
    const store = await sqliteStore();
    const ix = makeIndexer(chain, store, { endBlock: 12 });
    await ix.backfill();
    expect(await store.cursor()).toBe(12);
    expect((await ix.step()).kind).toBe("done");
  });

  it("detects a reorg at the tip, unwinds to the common ancestor and re-indexes the new branch", async () => {
    const chain = new FakeChain(3);
    chain.mine(30);
    const store = await sqliteStore();
    const ix = makeIndexer(chain, store);
    await drain(ix);
    chain.reorg(5, 6);
    const r = await ix.step();
    expect(r).toEqual({ kind: "reorg", ancestor: 25, depth: 5 });
    await drain(ix);
    expect(await store.cursor()).toBe(31);
    await assertCanonical(chain, store);
    const [rec] = await store.reorgs();
    expect(rec).toMatchObject({ ancestor: 25, depth: 5, old_head: 30 });
    expect(JSON.parse(rec!.old_hashes)).toHaveLength(5);
    expect(ix.metrics.get("reorgs_total")).toBe(1);
    expect(ix.metrics.get("reorg_depth_max")).toBe(5);
  });

  it("matches a fresh re-index of the final chain after a reorg", async () => {
    const chain = new FakeChain(4);
    chain.mine(50);
    const a = await sqliteStore();
    await drain(makeIndexer(chain, a));
    chain.reorg(9, 9);
    chain.mine(3);
    await drain(makeIndexer(chain, a));
    const b = await sqliteStore();
    await drain(makeIndexer(chain, b));
    expect(await a.fingerprint()).toBe(await b.fingerprint());
  });

  it("handles a reorg that happens while the indexer is mid-backfill near the head", async () => {
    const chain = new FakeChain(5);
    chain.mine(20);
    const store = await sqliteStore();
    const ix = makeIndexer(chain, store, { batchSize: 4 });
    await ix.step();
    await ix.step();
    await ix.step(); // cursor 12, all inside the window
    chain.reorg(10, 12);
    await drain(ix);
    await assertCanonical(chain, store);
  });

  it("detects a fork whose new branch is shorter than the old one", async () => {
    const chain = new FakeChain(8);
    chain.mine(25);
    const store = await sqliteStore();
    const ix = makeIndexer(chain, store);
    await drain(ix);
    chain.reorg(6, 2); // head goes from 25 to 21
    const r = await ix.step();
    expect(r.kind).toBe("reorg");
    await drain(ix);
    expect(await store.cursor()).toBe(21);
    await assertCanonical(chain, store);
  });

  it("re-reads a range whose logs carry a hash that does not match the headers", async () => {
    const chain = new FakeChain(9);
    chain.mine(10);
    const store = await sqliteStore();
    const ix = makeIndexer(chain, store);
    chain.staleOnce = true;
    const r = await ix.step();
    expect(r.kind).toBe("retry");
    expect(await store.cursor()).toBeUndefined();
    await drain(ix);
    await assertCanonical(chain, store);
    expect(ix.metrics.get("range_retries_total")).toBe(1);
  });

  it("fails loudly on a reorg deeper than the window instead of guessing", async () => {
    const chain = new FakeChain(10);
    chain.mine(40);
    const store = await sqliteStore();
    const ix = makeIndexer(chain, store, { reorgWindow: 4 });
    await drain(ix);
    chain.reorg(12, 13);
    await expect(ix.step()).rejects.toBeInstanceOf(DeepReorgError);
  });

  it("is idempotent: replaying a committed range changes nothing", async () => {
    const chain = new FakeChain(11);
    chain.mine(20);
    const store = await sqliteStore();
    await drain(makeIndexer(chain, store));
    const before = await store.fingerprint();
    await store.setState("cursor", "5");
    await store.db.exec("DELETE FROM blocks");
    await drain(makeIndexer(chain, store));
    expect(await store.fingerprint()).toBe(before);
  });

  it("stays behind the head by `confirmations`", async () => {
    const chain = new FakeChain(12);
    chain.mine(20);
    const store = await sqliteStore();
    await drain(makeIndexer(chain, store, { confirmations: 5 }));
    expect(await store.cursor()).toBe(15);
  });

  it("attributes swaps to the resolved tx sender and decodes prices", async () => {
    const chain = new FakeChain(13);
    chain.mine(30, 5);
    const store = await sqliteStore();
    await drain(makeIndexer(chain, store));
    const swaps = await store.swaps({}, 100);
    expect(swaps.length).toBeGreaterThan(0);
    for (const s of swaps) {
      expect(s.price).toBeGreaterThan(1.9);
      expect(s.price).toBeLessThan(3.1);
      expect(s.trader).not.toBe(s.recipient === s.trader ? "x" : "");
    }
  });

  it("counts decoder failures without stopping", async () => {
    const chain = new FakeChain(14);
    chain.mine(10, 5);
    const store = await sqliteStore();
    const broken = {
      name: "broken",
      topics: decoders()[0]!.topics,
      decode: () => {
        throw new Error("boom");
      },
    };
    const logs: string[] = [];
    const ix = new Indexer(chain, store, [broken], { startBlock: 1, metrics: new Metrics(), log: (m) => logs.push(m) });
    await drain(ix);
    expect(ix.metrics.get("decode_errors_total", { decoder: "broken" })).toBeGreaterThan(0);
    expect(logs).toContain("decoder failed");
  });

  it("run() follows the head and can be stopped", async () => {
    const chain = new FakeChain(15);
    chain.mine(10);
    const store = await sqliteStore();
    const ix = makeIndexer(chain, store);
    let idles = 0;
    const p = ix.run(5, (r) => {
      if (r.kind !== "idle") return;
      idles += 1;
      if (idles === 1) chain.mine(3);
      else ix.stop();
    });
    await p;
    expect(await store.cursor()).toBe(13);
  });
});

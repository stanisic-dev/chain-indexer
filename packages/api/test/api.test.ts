import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Metrics, type Store } from "@chain-indexer/indexer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakeChain, POOL, POOL_META, TOKEN } from "../../indexer/test/fake-chain.js";
import { drain, makeIndexer, sqliteStore } from "../../indexer/test/helpers.js";
import { createApi } from "../src/server.js";

let server: Server;
let base = "";
let store: Store;
let chain: FakeChain;
const metrics = new Metrics();

async function get(path: string, headers: Record<string, string> = {}) {
  const r = await fetch(base + path, { headers });
  return { status: r.status, headers: r.headers, body: r.status === 304 ? null : await r.json() };
}

beforeAll(async () => {
  chain = new FakeChain(42);
  chain.mine(120, 5);
  store = await sqliteStore();
  await store.putPool(POOL_META);
  await drain(makeIndexer(chain, store, { batchSize: 25 }));
  const api = createApi({ store, metrics, extraMetrics: () => "extra_metric 1\n" });
  server = createServer((req, res) => void api.handle(req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("REST", () => {
  it("reports health and status", async () => {
    expect((await get("/health")).body).toEqual({ ok: true });
    const s = await get("/api/v1/status");
    expect(s.body.cursor).toBe(120);
    expect(s.body.counts.swaps).toBeGreaterThan(10);
    expect(s.body.tip.number).toBe(120);
  });

  it("lists pools and one pool, 404 for unknown, 400 for malformed", async () => {
    expect((await get("/api/v1/pools")).body).toHaveLength(1);
    expect((await get(`/api/v1/pools/${POOL}`)).body.token0.symbol).toBe("TKN");
    expect((await get(`/api/v1/pools/0x${"1".repeat(40)}`)).status).toBe(404);
    expect((await get("/api/v1/pools/nope/swaps")).status).toBe(400);
    expect((await get("/api/v1/nothing")).status).toBe(404);
  });

  it("pages swaps with a keyset cursor without gaps or repeats", async () => {
    const all = await store.swaps({ pool: POOL }, 10_000);
    const seen: number[][] = [];
    let cursor: string | null = null;
    do {
      const r = await get(`/api/v1/pools/${POOL}/swaps?limit=7${cursor ? `&cursor=${cursor}` : ""}`);
      for (const s of r.body.items) seen.push([s.block_number, s.log_index]);
      cursor = r.body.next;
    } while (cursor);
    expect(seen).toEqual(all.map((s) => [s.block_number, s.log_index]));
  });

  it("pages transfers and holders", async () => {
    const t = await get(`/api/v1/tokens/${TOKEN}/transfers?limit=5`);
    expect(t.body.items).toHaveLength(5);
    expect(t.body.next).toBeTruthy();
    const t2 = await get(`/api/v1/tokens/${TOKEN}/transfers?limit=5&cursor=${t.body.next}`);
    expect(t2.body.items[0].block_number).toBeLessThanOrEqual(t.body.items[4].block_number);
    const h = await get(`/api/v1/tokens/${TOKEN}/holders?limit=2`);
    expect(h.body.items).toHaveLength(2);
    expect(h.body.total).toBeGreaterThan(2);
    const h2 = await get(`/api/v1/tokens/${TOKEN}/holders?limit=2&cursor=${h.body.next}`);
    expect(h2.body.items[0].address).not.toBe(h.body.items[0].address);
  });

  it("serves candles, top traders, whales, distribution, graph and activity", async () => {
    const c = await get(`/api/v1/pools/${POOL}/ohlc?interval=60`);
    expect(c.body.length).toBeGreaterThan(1);
    expect(c.body[0]).toHaveProperty("o");
    expect((await get(`/api/v1/pools/${POOL}/ohlc?interval=7`)).status).toBe(400);
    const tt = await get(`/api/v1/pools/${POOL}/top-traders?limit=3`);
    expect(tt.body.length).toBeLessThanOrEqual(3);
    const w = await get(`/api/v1/pools/${POOL}/whales`);
    expect(w.body.threshold).toBeGreaterThan(0);
    expect((await get(`/api/v1/pools/${POOL}/whales?min=-1`)).status).toBe(400);
    expect((await get(`/api/v1/tokens/${TOKEN}/distribution`)).body.length).toBeGreaterThan(0);
    const g = await get(`/api/v1/tokens/${TOKEN}/graph?nodes=4`);
    expect(g.body.nodes.length).toBeLessThanOrEqual(4);
    const trader = tt.body[0].address;
    const a = await get(`/api/v1/addresses/${trader}/activity?limit=3`);
    expect(a.body.items.length).toBeGreaterThan(0);
  });

  it("caches by data generation, answers 304 to a matching ETag and invalidates after a reorg", async () => {
    const first = await get(`/api/v1/pools/${POOL}/top-traders`);
    const etag = first.headers.get("etag")!;
    expect(first.headers.get("x-data-generation")).toBe("120.0");
    expect((await get(`/api/v1/pools/${POOL}/top-traders`, { "if-none-match": etag })).status).toBe(304);
    chain.reorg(4, 5, 6);
    await drain(makeIndexer(chain, store, { batchSize: 25 }));
    const after = await get(`/api/v1/pools/${POOL}/top-traders`, { "if-none-match": etag });
    expect(after.status).toBe(200);
    expect(after.headers.get("x-data-generation")).toBe("121.1");
    expect((await get("/api/v1/reorgs")).body[0]).toMatchObject({ ancestor: 116, depth: 4 });
    expect((await get("/api/v1/blocks?limit=3")).body).toHaveLength(3);
  });

  it("exposes metrics and handles CORS preflight and non-GET", async () => {
    const m = await (await fetch(base + "/metrics")).text();
    expect(m).toContain("chain_indexer_api_requests_total");
    expect(m).toContain("extra_metric 1");
    expect((await fetch(base + "/api/v1/status", { method: "OPTIONS" })).status).toBe(204);
    expect((await fetch(base + "/api/v1/status", { method: "DELETE" })).status).toBe(405);
  });
});

describe("GraphQL", () => {
  const gql = async (query: string, variables?: object) => {
    const r = await fetch(base + "/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query, variables }),
    });
    return { status: r.status, body: await r.json() };
  };

  it("answers queries with variables", async () => {
    const r = await gql(
      `query($p: String!) { pools { address token0 { symbol } } swaps(pool: $p, first: 2) { items { blockNumber price trader } next } candles(pool: $p, interval: 300) { t o c } topTraders(pool: $p, first: 1) { address volume } status { cursor } reorgs { depth } }`,
      { p: POOL },
    );
    expect(r.status).toBe(200);
    expect(r.body.data.swaps.items).toHaveLength(2);
    expect(r.body.data.pools[0].token0.symbol).toBe("TKN");
    expect(r.body.data.reorgs[0].depth).toBe(4);
  });

  it("serves transfers, holders and activity", async () => {
    const r = await gql(
      `{ transfers(token: "${TOKEN}", first: 2) { items { from to value } } holders(token: "${TOKEN}", first: 1) { total items { share } } }`,
    );
    expect(r.body.data.transfers.items).toHaveLength(2);
    expect(r.body.data.holders.items).toHaveLength(1);
    const addr = r.body.data.transfers.items[0].to;
    const a = await gql(`{ activity(address: "${addr}", first: 2) { items { kind } } }`);
    expect(a.body.data.activity.items.length).toBeGreaterThan(0);
  });

  it("works over GET, and rejects empty, oversized, mutation and invalid JSON", async () => {
    const g = await fetch(`${base}/graphql?query=${encodeURIComponent("{ status { cursor } }")}`);
    expect((await g.json()).data.status.cursor).toBeGreaterThan(0);
    expect((await gql("")).status).toBe(400);
    expect((await gql("{" + " ".repeat(5000) + "}")).status).toBe(413);
    expect((await gql("mutation { x }")).status).toBe(400);
    const bad = await fetch(base + "/graphql", { method: "POST", body: "{nope" });
    expect(bad.status).toBe(400);
    const err = await gql(`{ candles(pool: "${POOL}", interval: 7) { t } }`);
    expect(err.body.errors[0].message).toContain("interval");
  });
});

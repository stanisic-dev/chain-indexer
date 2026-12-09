import { describe, expect, it } from "vitest";
import { Metrics } from "../src/metrics.js";
import { JsonRpc, RateLimiter, RpcError, parseHeader, parseLog } from "../src/rpc.js";

type Req = { id: number; method: string; params: unknown[] };
type Handler = (req: Req) => { result?: unknown; error?: { code: number; message: string } } | undefined;

/** A fetch stand-in that answers JSON-RPC requests (single or batch) with `handler`. */
function fakeFetch(handler: Handler, opts: { status?: (n: number) => number; drop?: boolean } = {}) {
  let n = 0;
  const seen: Req[][] = [];
  const f = (async (_url: string, init: { body: string }) => {
    n += 1;
    const status = opts.status?.(n) ?? 200;
    const parsed = JSON.parse(init.body) as Req | Req[];
    const reqs = Array.isArray(parsed) ? parsed : [parsed];
    seen.push(reqs);
    if (status !== 200) return new Response("nope", { status });
    const out = reqs
      .map((r) => {
        const h = handler(r);
        return h ? { jsonrpc: "2.0", id: r.id, ...h } : undefined;
      })
      .filter((x) => x !== undefined && !(opts.drop && x.id === reqs[0]!.id && reqs.length > 1));
    // Reverse the batch so the client has to reorder by id.
    const body = Array.isArray(parsed) ? out.reverse() : out[0];
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { f, seen, calls: () => n };
}

const block = (n: number) => ({
  number: `0x${n.toString(16)}`,
  hash: `0xAB${n.toString(16).padStart(62, "0")}`,
  parentHash: `0xAB${(n - 1).toString(16).padStart(62, "0")}`,
  timestamp: `0x${(1000 + n).toString(16)}`,
});

const rawLog = (n: number, removed = false) => ({
  address: "0x00000000000000000000000000000000000000AA",
  topics: ["0xDEAD"],
  data: "0x",
  blockNumber: `0x${n.toString(16)}`,
  blockHash: `0xBB${n.toString(16).padStart(62, "0")}`,
  transactionHash: `0xCC${n.toString(16).padStart(62, "0")}`,
  logIndex: "0x1",
  removed,
});

describe("RateLimiter", () => {
  it("lets a burst through and then sleeps", async () => {
    const sleeps: number[] = [];
    const rl = new RateLimiter(2, 2, async (ms) => {
      sleeps.push(ms);
      await new Promise((r) => setTimeout(r, ms));
    });
    await rl.take();
    await rl.take();
    expect(sleeps).toEqual([]);
    await rl.take();
    expect(sleeps.length).toBeGreaterThan(0);
    expect(sleeps[0]!).toBeLessThanOrEqual(500);
  });
});

describe("JsonRpc", () => {
  it("parses blockNumber and single calls", async () => {
    const { f } = fakeFetch((r) => (r.method === "eth_blockNumber" ? { result: "0x2a" } : undefined));
    const rpc = new JsonRpc({ url: "http://x", fetch: f, rps: 1000 });
    expect(await rpc.blockNumber()).toBe(42);
  });

  it("batches, keeps input order and counts requests", async () => {
    const m = new Metrics();
    const { f, seen } = fakeFetch((r) => ({ result: block(Number.parseInt(String(r.params[0]), 16)) }));
    const rpc = new JsonRpc({ url: "http://x", fetch: f, rps: 1000, batchSize: 3, metrics: m });
    const hs = await rpc.headers([5, 6, 7, 8, 9]);
    expect(hs.map((h) => h.number)).toEqual([5, 6, 7, 8, 9]);
    expect(hs[0]!.hash).toBe(hs[0]!.hash.toLowerCase());
    expect(hs[0]!.timestamp).toBe(1005);
    expect(seen.map((b) => b.length)).toEqual([3, 2]);
    expect(m.render()).toMatch(/chain_indexer_rpc_requests_total 5/);
  });

  it("throws when a block is missing", async () => {
    const { f } = fakeFetch(() => ({ result: null }));
    const rpc = new JsonRpc({ url: "http://x", fetch: f, rps: 1000 });
    await expect(rpc.headers([1])).rejects.toThrow(/block 1 not found/);
  });

  it("retries 429 and 5xx, then succeeds", async () => {
    const m = new Metrics();
    const { f, calls } = fakeFetch(() => ({ result: "0x1" }), { status: (n) => (n === 1 ? 429 : n === 2 ? 503 : 200) });
    const rpc = new JsonRpc({ url: "http://x", fetch: f, rps: 1000, retries: 3, metrics: m });
    expect(await rpc.blockNumber()).toBe(1);
    expect(calls()).toBe(3);
    expect(m.render()).toMatch(/chain_indexer_rpc_retries_total 2/);
    expect(m.render()).toMatch(/chain_indexer_rpc_errors_total 2/);
  });

  it("does not retry a 4xx", async () => {
    const { f, calls } = fakeFetch(() => ({ result: "0x1" }), { status: () => 401 });
    const rpc = new JsonRpc({ url: "http://x", fetch: f, rps: 1000, retries: 3 });
    const err = await rpc.blockNumber().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RpcError);
    expect((err as RpcError).status).toBe(401);
    expect(calls()).toBe(1);
  });

  it("gives up after the retry budget", async () => {
    const { f, calls } = fakeFetch(() => ({ result: "0x1" }), { status: () => 500 });
    const rpc = new JsonRpc({ url: "http://x", fetch: f, rps: 1000, retries: 1 });
    await expect(rpc.blockNumber()).rejects.toThrow(/HTTP 500/);
    expect(calls()).toBe(2);
  });

  it("wraps network failures", async () => {
    const f = (async () => {
      throw new Error("socket hang up");
    }) as unknown as typeof fetch;
    const rpc = new JsonRpc({ url: "http://x", fetch: f, rps: 1000, retries: 0 });
    await expect(rpc.blockNumber()).rejects.toThrow(/network: socket hang up/);
  });

  it("surfaces JSON-RPC errors with their code", async () => {
    const { f } = fakeFetch(() => ({ error: { code: -32000, message: "execution reverted" } }));
    const rpc = new JsonRpc({ url: "http://x", fetch: f, rps: 1000, retries: 0 });
    const err = (await rpc.ethCall("0x01", "0x02").catch((e: unknown) => e)) as RpcError;
    expect(err.message).toBe("execution reverted");
    expect(err.code).toBe(-32000);
  });

  it("detects a missing response inside a batch", async () => {
    const { f } = fakeFetch(() => ({ result: "0x1" }), { drop: true });
    const rpc = new JsonRpc({ url: "http://x", fetch: f, rps: 1000, retries: 0 });
    await expect(
      rpc.batch([
        { method: "a", params: [] },
        { method: "b", params: [] },
      ]),
    ).rejects.toThrow(/missing response/);
  });

  it("splits log ranges above maxLogRange and drops removed logs", async () => {
    const ranges: [number, number][] = [];
    const { f } = fakeFetch((r) => {
      const p = r.params[0] as { fromBlock: string; toBlock: string; address?: string[]; topics?: unknown };
      const from = Number.parseInt(p.fromBlock, 16);
      const to = Number.parseInt(p.toBlock, 16);
      ranges.push([from, to]);
      expect(p.address).toEqual(["0xaa"]);
      expect(p.topics).toEqual([["0xdead"]]);
      return { result: [rawLog(from), rawLog(to, true)] };
    });
    const rpc = new JsonRpc({ url: "http://x", fetch: f, rps: 1000, maxLogRange: 10 });
    const logs = await rpc.logs({ fromBlock: 1, toBlock: 25, address: ["0xaa"], topics: [["0xdead"]] });
    expect(ranges).toEqual([
      [1, 10],
      [11, 20],
      [21, 25],
    ]);
    expect(logs.map((l) => l.blockNumber)).toEqual([1, 11, 21]);
    expect(logs[0]!.address).toBe("0x00000000000000000000000000000000000000aa");
    expect(await rpc.logs({ fromBlock: 5, toBlock: 4 })).toEqual([]);
  });

  it("halves the range when the provider says it is too large", async () => {
    const m = new Metrics();
    const { f } = fakeFetch((r) => {
      const p = r.params[0] as { fromBlock: string; toBlock: string };
      const from = Number.parseInt(p.fromBlock, 16);
      const to = Number.parseInt(p.toBlock, 16);
      if (to - from + 1 > 4) return { error: { code: -32005, message: "query returned more than 10000 results" } };
      return { result: [rawLog(from)] };
    });
    const rpc = new JsonRpc({ url: "http://x", fetch: f, rps: 1000, maxLogRange: 100, metrics: m });
    const logs = await rpc.logs({ fromBlock: 0, toBlock: 15 });
    expect(logs.map((l) => l.blockNumber)).toEqual([0, 4, 8, 12]);
    expect(m.render()).toMatch(/chain_indexer_rpc_log_range_splits_total 3/);
  });

  it("rethrows a too-large error on a single block", async () => {
    const { f } = fakeFetch(() => ({ error: { code: -32005, message: "response size exceeded" } }));
    const rpc = new JsonRpc({ url: "http://x", fetch: f, rps: 1000 });
    await expect(rpc.logs({ fromBlock: 3, toBlock: 3 })).rejects.toThrow(/response size/);
  });

  it("rethrows other log errors without splitting", async () => {
    const { f } = fakeFetch(() => ({ error: { code: -32602, message: "invalid params" } }));
    const rpc = new JsonRpc({ url: "http://x", fetch: f, rps: 1000, retries: 0 });
    await expect(rpc.logs({ fromBlock: 0, toBlock: 9 })).rejects.toThrow(/invalid params/);
  });

  it("encodes eth_call block tags", async () => {
    const tags: unknown[] = [];
    const { f } = fakeFetch((r) => {
      tags.push(r.params[1]);
      return { result: "0xbeef" };
    });
    const rpc = new JsonRpc({ url: "http://x", fetch: f, rps: 1000 });
    expect(await rpc.ethCall("0x01", "0x02")).toBe("0xbeef");
    await rpc.ethCall("0x01", "0x02", 255);
    expect(tags).toEqual(["latest", "0xff"]);
  });

  it("maps tx senders and skips unknown hashes", async () => {
    const { f } = fakeFetch((r) =>
      r.params[0] === "0x01" ? { result: { hash: "0x01", from: "0xABCDEF" } } : { result: null },
    );
    const rpc = new JsonRpc({ url: "http://x", fetch: f, rps: 1000 });
    const m = await rpc.txSenders(["0x01", "0x02"]);
    expect([...m.entries()]).toEqual([["0x01", "0xabcdef"]]);
  });
});

describe("parsers", () => {
  it("lower-cases and converts hex fields", () => {
    expect(parseHeader(block(16) as Parameters<typeof parseHeader>[0])).toMatchObject({ number: 16, timestamp: 1016 });
    type Raw = Parameters<typeof parseLog>[0];
    const l = parseLog({ ...(rawLog(2) as Raw), blockTimestamp: "0x10" });
    expect(l).toMatchObject({ blockNumber: 2, logIndex: 1, blockTimestamp: 16, topics: ["0xdead"] });
    expect("blockTimestamp" in parseLog(rawLog(2) as Raw)).toBe(false);
  });
});

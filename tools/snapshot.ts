/**
 * Builds the dashboard's static snapshot from a public RPC, using the indexer itself.
 *
 *   npx tsx tools/snapshot.ts [--rpc URL] [--pool ADDR] [--days 3] [--rps 4]
 *
 * 1. Index the pool's Swap events for the last N days (finalised blocks only) into tools/out/snapshot.db.
 * 2. Read the base token balance of the most active traders at the last block with eth_call.
 * 3. Write apps/dashboard/public/data/snapshot.json (compact, address-interned).
 * Rate-limited and resumable: re-running continues from the stored cursor.
 */
import { META_ABI, uniswapV3SwapDecoder, type Hex } from "@chain-indexer/core";
import { Indexer, JsonRpc, Metrics, RpcPoolResolver, SqliteDb, Store } from "@chain-indexer/indexer";
import { mkdirSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { decodeFunctionResult, encodeFunctionData } from "viem";

const { values: a } = parseArgs({
  options: {
    rpc: { type: "string", default: "https://base-rpc.publicnode.com" },
    pool: { type: "string", default: "0x0b1c2dcbbfa744ebd3fc17ff1a96a1e1eb4b2d69" },
    days: { type: "string", default: "3" },
    rps: { type: "string", default: "4" },
    holders: { type: "string", default: "400" },
    out: { type: "string", default: "apps/dashboard/public/data/snapshot.json" },
  },
});
const POOL = a.pool!.toLowerCase() as Hex;
const CONFIRMATIONS = 1_800; // a few minutes behind the head, well past the safe head

mkdirSync("tools/out", { recursive: true });
const metrics = new Metrics();
const rpc = new JsonRpc({ url: a.rpc!, rps: Number(a.rps), batchSize: 20, maxLogRange: 50_000, metrics });
const store = new Store(new SqliteDb("tools/out/snapshot.db"));
await store.init();

const head = await rpc.blockNumber();
// Measure the block time instead of assuming it (Base produces sub-second blocks).
const [h0, h1] = await rpc.headers([head - 100_000, head]);
const blockTime = (h1!.timestamp - h0!.timestamp) / 100_000;
const end = Number((await store.getState("snapshot_end")) ?? head - CONFIRMATIONS);
const start = Number(
  (await store.getState("snapshot_start")) ?? end - Math.round((Number(a.days) * 86_400) / blockTime),
);
await store.setState("snapshot_start", String(start));
await store.setState("snapshot_end", String(end));
console.log(`indexing ${POOL} blocks ${start}…${end} (${end - start + 1} blocks)`);

const ix = new Indexer(rpc, store, [uniswapV3SwapDecoder([POOL])], {
  startBlock: start,
  endBlock: end,
  batchSize: 50_000,
  reorgWindow: 32,
  resolveTxSenders: true,
  pools: new RpcPoolResolver(rpc, store, { [POOL]: { protocol: "uniswap-v3", base: "WETH" } }),
  metrics,
});
const t0 = Date.now();
await ix.backfill((r) => {
  if (r.kind === "indexed") {
    const pct = (((r.to - start) / (end - start)) * 100).toFixed(1);
    console.log(
      `${pct}% block ${r.to} swaps+${r.rows} rpc=${metrics.get("rpc_requests_total")} ${((Date.now() - t0) / 1000).toFixed(0)}s`,
    );
  }
});

const pool = (await store.pools()).find((p) => p.address === POOL)!;
const swaps = await store.allSwaps(POOL);
const baseTok = pool.base === 0 ? pool.token0 : pool.token1;
const quoteTok = pool.base === 0 ? pool.token1 : pool.token0;

// Most active traders by quote volume → read their base-token balance at the end block.
const vol = new Map<Hex, number>();
for (const s of swaps) vol.set(s.trader, (vol.get(s.trader) ?? 0) + s.quote_volume);
const top = [...vol.entries()]
  .sort((x, y) => y[1] - x[1])
  .slice(0, Number(a.holders))
  .map(([k]) => k);
const calls = top.map((addr) => ({
  method: "eth_call",
  params: [
    { to: baseTok.address, data: encodeFunctionData({ abi: META_ABI, functionName: "balanceOf", args: [addr] }) },
    `0x${end.toString(16)}`,
  ],
}));
const raw = await rpc.batch<Hex>(calls);
const balances = top.map(
  (addr, i) =>
    [
      addr,
      (decodeFunctionResult({ abi: META_ABI, functionName: "balanceOf", data: raw[i]! }) as bigint).toString(),
    ] as const,
);

// Intern addresses so the file stays small.
const index = new Map<string, number>();
const addrs: string[] = [];
const id = (x: string) => {
  let i = index.get(x);
  if (i === undefined) {
    i = addrs.length;
    addrs.push(x);
    index.set(x, i);
  }
  return i;
};
const round = (x: number, d: number) => Number(x.toPrecision(d));
// Uniswap V3 pools expose their fee tier (hundredths of a basis point): fee() = 0xddca3f43.
const fee = pool.protocol === "uniswap-v3" ? Number(BigInt(await rpc.ethCall(pool.address, "0xddca3f43", end))) : 3000;
const snapshot = {
  version: 1,
  chain: { id: 8453, name: "Base", explorer: "https://basescan.org" },
  source: { rpc: new URL(a.rpc!).host, takenAt: new Date().toISOString(), fromBlock: start, toBlock: end },
  pool: { ...pool, fee },
  base: baseTok,
  quote: quoteTok,
  // [block, logIndex, timestamp, trader, sender, price, baseAmount, quoteVolume, txHash]
  swaps: swaps.map((s) => [
    s.block_number,
    s.log_index,
    s.timestamp,
    id(s.trader),
    id(s.sender),
    round(s.price, 8),
    round(s.base_amount, 8),
    round(s.quote_volume, 8),
    s.tx_hash,
  ]),
  // Balances of the most active traders, read with eth_call at `toBlock`.
  holders: balances.map(([addrx, bal]) => [id(addrx), bal]),
  addresses: addrs,
  stats: {
    rpcRequests: metrics.get("rpc_requests_total"),
    rpcRetries: metrics.get("rpc_retries_total"),
    seconds: Math.round((Date.now() - t0) / 1000),
  },
};
mkdirSync(a.out!.split("/").slice(0, -1).join("/"), { recursive: true });
const json = JSON.stringify(snapshot);
writeFileSync(a.out!, json);
console.log(
  `wrote ${a.out} — ${swaps.length} swaps, ${balances.length} balances, ${(json.length / 1e6).toFixed(2)} MB`,
);
await store.close();

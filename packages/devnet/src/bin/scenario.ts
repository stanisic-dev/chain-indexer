#!/usr/bin/env tsx
/**
 * Seeds a running anvil with the demo market and keeps it busy: random trades every TICK_MS, and a reorg of
 * 1–REORG_MAX_DEPTH blocks every REORG_EVERY ticks. Writes an indexer config for that market to CONFIG_OUT.
 *
 *   RPC_URL=http://anvil:8545 CONFIG_OUT=/shared/indexer.json tsx packages/devnet/src/bin/scenario.ts
 */
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { clients, deployMarket, rpc, Scenario } from "../index.js";

const env = process.env;
const url = env.RPC_URL ?? "http://127.0.0.1:8545";
const out = env.CONFIG_OUT ?? "./indexer.devnet.json";
const tickMs = Number(env.TICK_MS ?? 1500);
const reorgEvery = Number(env.REORG_EVERY ?? 40);
const maxDepth = Number(env.REORG_MAX_DEPTH ?? 4);
const seed = Number(env.SEED ?? 7);
const log = (msg: string, data?: Record<string, unknown>) =>
  console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...data }));

const c = clients(url);
for (let i = 0; ; i++) {
  try {
    await c.pub.getBlockNumber();
    break;
  } catch {
    if (i > 60) throw new Error(`no node at ${url}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}
const start = Number(await c.pub.getBlockNumber());
const m = await deployMarket(c);
log("market deployed", { ...m, traders: m.traders.length });

const config = {
  rpcUrl: url,
  rps: 50,
  batchSize: 200,
  maxLogRange: 5_000,
  startBlock: start,
  reorgWindow: 64,
  pollMs: 1_000,
  resolveTxSenders: true,
  tokens: [m.base, m.quote],
  pools: { [m.pool]: { protocol: "uniswap-v3", base: "DEMO" } },
  suiteContracts: [m.staking, m.vesting],
};
mkdirSync(dirname(out), { recursive: true });
writeFileSync(`${out}.tmp`, JSON.stringify(config, null, 2));
renameSync(`${out}.tmp`, out);
log("indexer config written", { path: out });

const s = new Scenario(c, m, seed);
let stop = false;
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => (stop = true));
for (let tick = 1; !stop; tick++) {
  if (tick % reorgEvery === 0) {
    const depth = 1 + Math.floor(Math.random() * maxDepth);
    try {
      await s.reorg(depth, depth + 1);
      log("reorg", { depth, head: Number(await rpc<string>(c, "eth_blockNumber", [])) });
    } catch (e) {
      log("reorg failed", { error: String(e) });
    }
  } else {
    const a = await s.tick();
    if (tick % 20 === 0) log("tick", { tick, last: a });
  }
  await new Promise((r) => setTimeout(r, tickMs));
}
log("scenario stopped");

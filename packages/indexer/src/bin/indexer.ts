#!/usr/bin/env tsx
/**
 * chain-indexer — backfill then follow the head.
 *
 *   chain-indexer --config indexer.config.json            # run forever
 *   chain-indexer --config indexer.config.json --once     # backfill to endBlock/head and exit
 *
 * Env overrides: RPC_URL, DATABASE_URL, START_BLOCK, END_BLOCK, RPS, CONFIRMATIONS, METRICS_PORT.
 */
import { createServer } from "node:http";
import { parseArgs } from "node:util";
import { decodersFor, loadConfig } from "../config.js";
import { openDb } from "../db.js";
import { Indexer } from "../indexer.js";
import { RpcPoolResolver } from "../meta.js";
import { Metrics } from "../metrics.js";
import { JsonRpc } from "../rpc.js";
import { Store } from "../store.js";

const { values } = parseArgs({ options: { config: { type: "string" }, once: { type: "boolean", default: false } } });
const cfg = loadConfig(values.config);
const metrics = new Metrics();
const rpc = new JsonRpc({
  url: cfg.rpcUrl,
  rps: cfg.rps,
  batchSize: cfg.rpcBatchSize,
  maxLogRange: cfg.maxLogRange,
  metrics,
});
const store = new Store(await openDb(cfg.database));
await store.init();

const log = (msg: string, data?: Record<string, unknown>) =>
  console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...data }));

const ix = new Indexer(rpc, store, decodersFor(cfg), {
  startBlock: cfg.startBlock,
  ...(cfg.endBlock !== undefined ? { endBlock: cfg.endBlock } : {}),
  batchSize: cfg.batchSize,
  reorgWindow: cfg.reorgWindow,
  confirmations: cfg.confirmations,
  resolveTxSenders: cfg.resolveTxSenders,
  pools: new RpcPoolResolver(rpc, store, cfg.pools),
  metrics,
  log,
});

if (cfg.metricsPort) {
  createServer((req, res) => {
    if (req.url === "/metrics") {
      res.writeHead(200, { "content-type": "text/plain; version=0.0.4" });
      res.end(metrics.render());
    } else {
      res.writeHead(req.url === "/health" ? 200 : 404).end();
    }
  }).listen(cfg.metricsPort, () => log("metrics listening", { port: cfg.metricsPort }));
}

const onStep = (r: Awaited<ReturnType<Indexer["step"]>>) => {
  if (r.kind === "indexed") log("indexed", { from: r.from, to: r.to, logs: r.logs, rows: r.rows });
  else if (r.kind === "reorg") log("reorg", { ancestor: r.ancestor, depth: r.depth });
};

const shutdown = () => {
  ix.stop();
  setTimeout(() => process.exit(0), 500).unref();
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

log("starting", {
  rpc: cfg.rpcUrl.replace(/\/\/[^/]*@/, "//***@"),
  db: cfg.database.split("@").pop(),
  start: cfg.startBlock,
});
if (values.once) {
  const cursor = await ix.backfill(onStep);
  log("backfill complete", { cursor, ...(await store.counts()) });
  await store.close();
} else {
  await ix.run(cfg.pollMs, onStep);
  await store.close();
}

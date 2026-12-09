/**
 * Records what the indexer does across real forks on a local anvil, for the dashboard's reorg visualiser.
 *
 *   npx tsx tools/record-reorg.ts            # needs anvil on PATH and `npm run contracts:build`
 *
 * Every frame is a real observation: the node's canonical chain (eth_getBlockByNumber), the block hashes the
 * indexer has stored, its cursor and its row counts. Output: apps/dashboard/public/data/reorg-trace.json.
 */
import { erc20TransferDecoder, uniswapV3SwapDecoder } from "@chain-indexer/core";
import { clients, deployMarket, Scenario, startAnvil } from "@chain-indexer/devnet";
import { Indexer, JsonRpc, RpcPoolResolver, SqliteDb, Store } from "@chain-indexer/indexer";
import { writeFileSync } from "node:fs";

const K = 12;
const anvil = await startAnvil();
try {
  const c = clients(anvil.url);
  const market = await deployMarket(c);
  const scenario = new Scenario(c, market, 11);
  const store = new Store(new SqliteDb(":memory:"));
  await store.init();
  const rpc = new JsonRpc({ url: anvil.url, rps: 500 });
  const deployedAt = Number(await c.pub.getBlockNumber());
  for (let i = 0; i < 6; i++) await scenario.tick();
  const ix = new Indexer(
    rpc,
    store,
    [erc20TransferDecoder([market.base, market.quote]), uniswapV3SwapDecoder([market.pool])],
    {
      startBlock: deployedAt - 4,
      batchSize: 4,
      reorgWindow: 24,
      pools: new RpcPoolResolver(rpc, store, { [market.pool]: { protocol: "uniswap-v3", base: "DEMO" } }),
    },
  );

  type Kind = "mine" | "index" | "fork" | "detect" | "rollback" | "reindex" | "idle";
  const frames: unknown[] = [];
  let orphan: { n: number; h: string }[] = [];

  const frame = async (kind: Kind, title: string, detail: string, extra: Record<string, unknown> = {}) => {
    const head = await rpc.blockNumber();
    const nums = Array.from({ length: K }, (_, i) => head - K + 1 + i).filter((n) => n >= 0);
    const chain = (await rpc.headers(nums)).map((x) => ({ n: x.number, h: x.hash }));
    const stored = (await store.headers(K + 4)).reverse().map((x) => ({ n: x.number, h: x.hash }));
    const counts = await store.counts();
    frames.push({
      kind,
      title,
      detail,
      chain,
      orphan,
      stored,
      cursor: (await store.cursor()) ?? null,
      rows: { transfers: counts.transfers, swaps: counts.swaps },
      reorgs: counts.reorgs,
      window: (await store.headers(10_000)).length,
      ...extra,
    });
  };

  const indexUntilIdle = async (kind: "index" | "reindex") => {
    for (;;) {
      const r = await ix.step();
      if (r.kind === "indexed")
        await frame(
          kind,
          r.from === r.to ? `Indexed block ${r.from}` : `Indexed blocks ${r.from}–${r.to}`,
          `${r.logs} logs decoded into ${r.rows} rows; window headers stored; cursor → ${r.to}.`,
        );
      if (r.kind === "idle") return;
    }
  };

  const saved: { snap?: `0x${string}` } = {};
  const fork = async (how: "reorg" | "revert", depth: number, extra: number) => {
    const head = await rpc.blockNumber();
    const before = await rpc.headers(Array.from({ length: depth }, (_, i) => head - depth + 1 + i));
    if (how === "reorg") {
      await scenario.reorg(depth, depth + extra);
    } else {
      await scenario.revert(saved.snap!);
      for (let i = 0; i < depth + extra; i++) await scenario.tick();
    }
    orphan = before.map((x) => ({ n: x.number, h: x.hash }));
    const newHead = await rpc.blockNumber();
    await frame(
      "fork",
      how === "reorg"
        ? `Node switched branch: last ${depth} blocks replaced`
        : `Node reverted ${depth} blocks and mined a longer branch`,
      `The blocks the indexer stored above ${head - depth} are now orphaned. New head ${newHead}.`,
    );
    const stored = await store.headers(64);
    const canon = new Map(
      (await rpc.headers(stored.filter((x) => x.number <= newHead).map((x) => x.number))).map((x) => [
        x.number,
        x.hash,
      ]),
    );
    const stale = stored.filter((x) => canon.get(x.number) !== x.hash).map((x) => x.number);
    await frame(
      "detect",
      "Tip hash mismatch detected",
      `Stored hash of block ${Math.max(...stale)} differs from the node. Walking back through the ${stored.length}-block ancestry window.`,
      { stale },
    );
    const r = await ix.step();
    if (r.kind !== "reorg") throw new Error(`expected a reorg, got ${r.kind}`);
    await frame(
      "rollback",
      `Rolled back to common ancestor ${r.ancestor}`,
      `Deleted every row above block ${r.ancestor} in one transaction (depth ${r.depth}); reorg recorded.`,
      { ancestor: r.ancestor },
    );
    await indexUntilIdle("reindex");
    orphan = [];
  };

  await frame(
    "mine",
    "Chain is ahead of the indexer",
    `Contracts deployed and a few trades mined. The indexer starts at block ${deployedAt - 4}.`,
  );
  await indexUntilIdle("index");
  await frame(
    "idle",
    "Caught up with the head",
    "Idle: the cursor equals the head. Every stored row sits on a canonical block.",
  );
  for (let i = 0; i < 3; i++) await scenario.tick();
  await indexUntilIdle("index");
  await fork("reorg", 3, 1);
  await frame(
    "idle",
    "Consistent again",
    "Rows on the orphaned branch are gone; the new branch is indexed. Same result as a fresh re-index.",
  );
  saved.snap = await scenario.snapshot();
  for (let i = 0; i < 2; i++) await scenario.tick();
  await indexUntilIdle("index");
  await fork("revert", 2, 2);
  await frame(
    "idle",
    "Consistent again",
    "Two forks handled: one same-length branch swap and one longer replacement branch.",
  );

  writeFileSync(
    "apps/dashboard/public/data/reorg-trace.json",
    JSON.stringify({ version: 1, recordedAt: new Date().toISOString(), anvil: true, frames }),
  );
  console.log(`wrote ${frames.length} frames`);
} finally {
  await anvil.stop();
}

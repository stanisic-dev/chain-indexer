import { suiteEventsDecoder, erc20TransferDecoder, uniswapV3SwapDecoder, type Hex } from "@chain-indexer/core";
import { Indexer, JsonRpc, RpcPoolResolver, SqliteDb, Store } from "@chain-indexer/indexer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startAnvil, type Anvil } from "../src/anvil.js";
import { clients, deployMarket, runDeployScript, type DemoMarket } from "../src/deploy.js";
import { Scenario } from "../src/scenario.js";

/**
 * Real-chain reorg tests: a local anvil, the real contracts, the real JSON-RPC client. Forks are produced two ways:
 * `anvil_reorg` (replace the last N blocks) and `evm_snapshot`/`evm_revert` followed by a longer branch.
 */
let anvil: Anvil;
let market: DemoMarket;
let scenario: Scenario;
let c: ReturnType<typeof clients>;

const newStore = async () => {
  const s = new Store(new SqliteDb(":memory:"));
  await s.init();
  return s;
};

function indexer(store: Store, extra: Hex[] = []) {
  const rpc = new JsonRpc({ url: anvil.url, rps: 500, batchSize: 50 });
  const decoders = [
    erc20TransferDecoder([market.base, market.quote]),
    uniswapV3SwapDecoder([market.pool]),
    suiteEventsDecoder([market.staking, market.vesting, ...extra]),
  ];
  return new Indexer(rpc, store, decoders, {
    startBlock: 1,
    batchSize: 10,
    reorgWindow: 32,
    resolveTxSenders: true,
    pools: new RpcPoolResolver(rpc, store, { [market.pool]: { protocol: "uniswap-v3", base: "DEMO" } }),
  });
}

async function settle(ix: Indexer) {
  let reorgs = 0;
  for (let i = 0; i < 500; i++) {
    const r = await ix.step();
    if (r.kind === "reorg") reorgs++;
    if (r.kind === "idle") return reorgs;
  }
  throw new Error("did not settle");
}

/** Every stored row must sit on the block hash anvil reports as canonical now. */
async function assertCanonical(store: Store) {
  const rows = [
    ...(await store.db.all<{ block_number: number; block_hash: string }>(
      "SELECT block_number, block_hash FROM transfers",
    )),
    ...(await store.db.all<{ block_number: number; block_hash: string }>("SELECT block_number, block_hash FROM swaps")),
    ...(await store.db.all<{ block_number: number; block_hash: string }>(
      "SELECT block_number, block_hash FROM contract_events",
    )),
  ];
  const nums = [...new Set(rows.map((r) => Number(r.block_number)))];
  const canon = new Map<number, string>();
  for (const n of nums) canon.set(n, (await c.pub.getBlock({ blockNumber: BigInt(n) })).hash!.toLowerCase());
  for (const r of rows) expect(r.block_hash).toBe(canon.get(Number(r.block_number)));
}

async function assertMatchesFreshIndex(store: Store) {
  const fresh = await newStore();
  await settle(indexer(fresh));
  expect(await store.fingerprint()).toBe(await fresh.fingerprint());
  return fresh;
}

beforeAll(async () => {
  anvil = await startAnvil();
  c = clients(anvil.url);
  market = await deployMarket(c);
  scenario = new Scenario(c, market, 7);
}, 60_000);

afterAll(async () => {
  await anvil?.stop();
});

describe("indexer against anvil", () => {
  const store = newStore();

  it("indexes deployments, transfers, swaps and suite events", async () => {
    for (let i = 0; i < 30; i++) await scenario.tick();
    const s = await store;
    await settle(indexer(s));
    const counts = await s.counts();
    expect(counts.swaps).toBeGreaterThan(5);
    expect(counts.transfers).toBeGreaterThan(20);
    expect(counts.contract_events).toBeGreaterThan(0);
    const [pool] = await s.pools();
    expect(pool).toMatchObject({
      address: market.pool,
      token0: { symbol: "DEMO", decimals: 18 },
      token1: { symbol: "dUSD", decimals: 6 },
    });
    const swaps = await s.swaps({ pool: market.pool }, 1000);
    for (const sw of swaps) {
      expect(sw.price).toBeGreaterThan(1);
      expect(sw.price).toBeLessThan(4);
    }
    await assertCanonical(s);
  });

  it("unwinds an anvil_reorg of the last 3 blocks and converges to a fresh index", async () => {
    const s = await store;
    const ix = indexer(s);
    const before = (await s.cursor())!;
    await scenario.reorg(3, 4);
    expect(await settle(ix)).toBe(1);
    const [rec] = await s.reorgs();
    expect(rec).toMatchObject({ ancestor: before - 3, depth: 3 });
    await assertCanonical(s);
    await assertMatchesFreshIndex(s);
  });

  it("survives repeated reorgs interleaved with new activity", async () => {
    const s = await store;
    const ix = indexer(s);
    for (let round = 0; round < 4; round++) {
      for (let i = 0; i < 6; i++) await scenario.tick();
      await settle(ix);
      await scenario.reorg(1 + (round % 3) * 2);
      for (let i = 0; i < 2; i++) await scenario.tick();
    }
    await settle(ix);
    await assertCanonical(s);
    await assertMatchesFreshIndex(s);
    expect((await s.reorgs(50)).length).toBeGreaterThanOrEqual(5);
  });

  it("detects a snapshot/revert fork with a longer replacement branch", async () => {
    const s = await store;
    const ix = indexer(s);
    const snap = await scenario.snapshot();
    for (let i = 0; i < 4; i++) await scenario.tick();
    await settle(ix);
    const orphanHead = (await s.cursor())!;
    await scenario.revert(snap);
    for (let i = 0; i < 7; i++) await scenario.tick();
    expect(await settle(ix)).toBe(1);
    expect((await s.reorgs(1))[0]!.old_head).toBe(orphanHead);
    await assertCanonical(s);
    await assertMatchesFreshIndex(s);
  });

  it("deploys the suite with the forge script (anvil only) and decodes its events", async () => {
    const addrs = await runDeployScript(anvil.url);
    expect(Object.keys(addrs)).toEqual(expect.arrayContaining(["vesting", "staking", "airdrop", "timelock"]));
    const s = await newStore();
    const rpc = new JsonRpc({ url: anvil.url, rps: 500 });
    const ix = new Indexer(rpc, s, [suiteEventsDecoder([addrs.vesting!, addrs.staking!, addrs.airdrop!])], {
      startBlock: 1,
      batchSize: 50,
    });
    await settle(ix);
    const names = (await s.events({}, 100)).map((e) => e.name).sort();
    expect(names).toEqual(expect.arrayContaining(["Claimed", "RewardAdded", "Staked", "VestingCreated"]));
  }, 120_000);
});

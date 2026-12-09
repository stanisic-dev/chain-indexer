import { META_ABI, type Hex } from "@chain-indexer/core";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeFunctionResult, decodeFunctionData } from "viem";
import { describe, expect, it } from "vitest";
import { DEFAULTS, decodersFor, loadConfig } from "../src/config.js";
import { openDb, SqliteDb } from "../src/db.js";
import { RpcPoolResolver, StaticPoolResolver, type CallSource } from "../src/meta.js";
import { POOL_META } from "./fake-chain.js";
import { sqliteStore } from "./helpers.js";

const POOL = "0x00000000000000000000000000000000000000Cc" as Hex;
const T0 = "0x0000000000000000000000000000000000000001" as Hex;
const T1 = "0x0000000000000000000000000000000000000002" as Hex;

/** Answers META_ABI calls from a table; tokens without a symbol revert. */
function fakeChain(symbols: Record<string, string | undefined>) {
  let calls = 0;
  const src: CallSource = {
    async ethCall(to, data) {
      calls += 1;
      const { functionName } = decodeFunctionData({ abi: META_ABI, data });
      const addr = to.toLowerCase();
      if (functionName === "token0") return encodeFunctionResult({ abi: META_ABI, functionName, result: T0 });
      if (functionName === "token1") return encodeFunctionResult({ abi: META_ABI, functionName, result: T1 });
      if (functionName === "symbol") {
        const s = symbols[addr];
        if (!s) throw new Error("execution reverted");
        return encodeFunctionResult({ abi: META_ABI, functionName, result: s });
      }
      if (functionName === "decimals") {
        if (!symbols[addr]) throw new Error("execution reverted");
        return encodeFunctionResult({ abi: META_ABI, functionName, result: addr === T1 ? 6 : 18 });
      }
      throw new Error(`unexpected ${functionName}`);
    },
  };
  return { src, calls: () => calls };
}

describe("RpcPoolResolver", () => {
  it("reads metadata once, persists it and picks the base by symbol", async () => {
    const store = await sqliteStore();
    const chain = fakeChain({ [T0]: "WETH", [T1]: "USDC" });
    const r = new RpcPoolResolver(chain.src, store, { [POOL.toLowerCase()]: { protocol: "uniswap-v3", base: "usdc" } });
    const meta = await r.resolve(POOL);
    expect(meta).toMatchObject({
      address: POOL.toLowerCase(),
      protocol: "uniswap-v3",
      base: 1,
      token0: { symbol: "WETH", decimals: 18 },
      token1: { symbol: "USDC", decimals: 6 },
    });
    const n = chain.calls();
    await r.resolve(POOL);
    expect(chain.calls()).toBe(n);
    expect((await store.pools()).map((p) => p.address)).toEqual([POOL.toLowerCase()]);

    // A fresh resolver over the same store does not touch the chain.
    const again = new RpcPoolResolver(fakeChain({}).src, store, {});
    expect(await again.resolve(POOL)).toMatchObject({ base: 1 });
  });

  it("defaults the base to token0 and falls back when symbol/decimals revert", async () => {
    const store = await sqliteStore();
    const chain = fakeChain({});
    const r = new RpcPoolResolver(chain.src, store, { [POOL.toLowerCase()]: { protocol: "uniswap-v2" } });
    const meta = await r.resolve(POOL);
    expect(meta?.base).toBe(0);
    expect(meta?.token0).toEqual({ address: T0, symbol: T0.slice(0, 8), decimals: 18 });
    expect(await r.token(T0)).toBe(meta?.token0);
  });

  it("accepts the base as an address and ignores pools without a hint", async () => {
    const store = await sqliteStore();
    const r = new RpcPoolResolver(fakeChain({ [T0]: "A", [T1]: "B" }).src, store, {
      [POOL.toLowerCase()]: { protocol: "uniswap-v3", base: T1 },
    });
    expect((await r.resolve(POOL))?.base).toBe(1);
    expect(await r.resolve("0x00000000000000000000000000000000000000dd")).toBeUndefined();
  });
});

describe("StaticPoolResolver", () => {
  it("looks pools up case-insensitively", async () => {
    const r = new StaticPoolResolver([POOL_META]);
    expect(await r.resolve(POOL_META.address.toUpperCase().replace("0X", "0x") as Hex)).toBe(POOL_META);
    expect(await r.resolve("0x0000000000000000000000000000000000000fff")).toBeUndefined();
  });
});

describe("config", () => {
  it("returns defaults without a file", () => {
    expect(loadConfig(undefined, {})).toEqual(DEFAULTS);
  });

  it("merges the file, applies env overrides and lower-cases addresses", () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-cfg-"));
    const path = join(dir, "c.json");
    writeFileSync(
      path,
      JSON.stringify({
        rps: 2,
        tokens: ["0xAAAA"],
        suiteContracts: ["0xBBBB"],
        pools: { "0xCCCC": { protocol: "uniswap-v2" }, "0xDDDD": { protocol: "uniswap-v3", base: "WETH" } },
      }),
    );
    const c = loadConfig(path, {
      RPC_URL: "http://node:8545",
      DATABASE_URL: "postgres://db/x",
      START_BLOCK: "10",
      END_BLOCK: "20",
      RPS: "9",
      METRICS_PORT: "9100",
      CONFIRMATIONS: "2",
    });
    expect(c).toMatchObject({
      rpcUrl: "http://node:8545",
      database: "postgres://db/x",
      startBlock: 10,
      endBlock: 20,
      rps: 9,
      metricsPort: 9100,
      confirmations: 2,
      tokens: ["0xaaaa"],
      suiteContracts: ["0xbbbb"],
    });
    expect(Object.keys(c.pools)).toEqual(["0xcccc", "0xdddd"]);
    expect(decodersFor(c).map((d) => d.name)).toEqual([
      "erc20-transfer",
      "uniswap-v2-swap",
      "uniswap-v3-swap",
      "suite-events",
    ]);
  });

  it("builds no decoders for an empty config", () => {
    expect(decodersFor(DEFAULTS)).toEqual([]);
  });
});

describe("db", () => {
  it("opens SQLite from URLs and rolls back failed transactions", async () => {
    const mem = await openDb("sqlite::memory:");
    expect(mem.dialect).toBe("sqlite");
    await mem.exec("CREATE TABLE t (v INTEGER); INSERT INTO t VALUES (1);");
    await expect(
      mem.transaction(async (tx) => {
        await tx.exec("INSERT INTO t VALUES (?)", [2]);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await mem.all("SELECT v FROM t")).toEqual([{ v: 1 }]);
    await mem.close();

    const dir = mkdtempSync(join(tmpdir(), "ci-db-"));
    const file = await openDb(`sqlite:${join(dir, "x.db")}`);
    expect(file).toBeInstanceOf(SqliteDb);
    await file.exec("CREATE TABLE t (v INTEGER)");
    await file.close();
    expect(await openDb("sqlite:")).toBeInstanceOf(SqliteDb);
  });
});

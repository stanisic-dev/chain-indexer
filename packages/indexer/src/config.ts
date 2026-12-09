import {
  erc20TransferDecoder,
  suiteEventsDecoder,
  uniswapV2SwapDecoder,
  uniswapV3SwapDecoder,
  type Decoder,
  type Hex,
} from "@chain-indexer/core";
import { readFileSync } from "node:fs";
import type { PoolHint } from "./meta.js";

/** Indexer configuration, from a JSON file (`--config`) with environment overrides for the deploy-time values. */
export interface IndexerConfig {
  rpcUrl: string;
  /** Requests per second against the RPC. Public endpoints want this low. */
  rps: number;
  batchSize: number;
  rpcBatchSize: number;
  maxLogRange: number;
  database: string;
  startBlock: number;
  endBlock?: number;
  reorgWindow: number;
  confirmations: number;
  pollMs: number;
  resolveTxSenders: boolean;
  metricsPort?: number;
  tokens: Hex[];
  pools: Record<string, PoolHint>;
  /** Contracts from `contracts/` whose events go to `contract_events`. */
  suiteContracts: Hex[];
}

export const DEFAULTS: IndexerConfig = {
  rpcUrl: "http://127.0.0.1:8545",
  rps: 5,
  batchSize: 500,
  rpcBatchSize: 20,
  maxLogRange: 2_000,
  database: "sqlite:./chain-indexer.db",
  startBlock: 0,
  reorgWindow: 64,
  confirmations: 0,
  pollMs: 2_000,
  resolveTxSenders: false,
  tokens: [],
  pools: {},
  suiteContracts: [],
};

export function loadConfig(path?: string, env: NodeJS.ProcessEnv = process.env): IndexerConfig {
  const file = path ? (JSON.parse(readFileSync(path, "utf8")) as Partial<IndexerConfig>) : {};
  const c: IndexerConfig = { ...DEFAULTS, ...file };
  if (env.RPC_URL) c.rpcUrl = env.RPC_URL;
  if (env.DATABASE_URL) c.database = env.DATABASE_URL;
  if (env.START_BLOCK) c.startBlock = Number(env.START_BLOCK);
  if (env.END_BLOCK) c.endBlock = Number(env.END_BLOCK);
  if (env.RPS) c.rps = Number(env.RPS);
  if (env.METRICS_PORT) c.metricsPort = Number(env.METRICS_PORT);
  if (env.CONFIRMATIONS) c.confirmations = Number(env.CONFIRMATIONS);
  c.tokens = c.tokens.map((a) => a.toLowerCase() as Hex);
  c.suiteContracts = c.suiteContracts.map((a) => a.toLowerCase() as Hex);
  c.pools = Object.fromEntries(Object.entries(c.pools).map(([k, v]) => [k.toLowerCase(), v]));
  return c;
}

/** Builds the decoder set from config. Empty lists mean "not indexed", never "everything". */
export function decodersFor(c: IndexerConfig): Decoder[] {
  const out: Decoder[] = [];
  if (c.tokens.length) out.push(erc20TransferDecoder(c.tokens));
  const v2 = Object.entries(c.pools)
    .filter(([, h]) => h.protocol === "uniswap-v2")
    .map(([a]) => a as Hex);
  const v3 = Object.entries(c.pools)
    .filter(([, h]) => h.protocol === "uniswap-v3")
    .map(([a]) => a as Hex);
  if (v2.length) out.push(uniswapV2SwapDecoder(v2));
  if (v3.length) out.push(uniswapV3SwapDecoder(v3));
  if (c.suiteContracts.length) out.push(suiteEventsDecoder(c.suiteContracts));
  return out;
}

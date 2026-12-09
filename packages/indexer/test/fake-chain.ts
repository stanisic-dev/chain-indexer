import { TOPIC, UNIV3_SWAP, type BlockHeader, type Hex, type PoolMeta, type RawLog } from "@chain-indexer/core";
import { encodeAbiParameters, encodeEventTopics, keccak256, toHex } from "viem";
import type { ChainSource } from "../src/indexer.js";

export const TOKEN = "0x00000000000000000000000000000000000000aa" as Hex;
export const POOL = "0x00000000000000000000000000000000000000bb" as Hex;
export const ADDRS = Array.from({ length: 6 }, (_, i) => `0x${(i + 1).toString(16).padStart(40, "0")}` as Hex);

export const POOL_META: PoolMeta = {
  address: POOL,
  protocol: "uniswap-v3",
  token0: { address: TOKEN, symbol: "TKN", decimals: 18 },
  token1: { address: "0x00000000000000000000000000000000000000cc", symbol: "USD", decimals: 6 },
  base: 0,
};

interface Block {
  header: BlockHeader;
  logs: RawLog[];
}

/** Tiny deterministic PRNG so a fork's contents depend only on its seed. */
export function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 0x1_0000_0000;
  };
}

/**
 * An in-memory chain with real ABI-encoded Transfer and V3 Swap logs. `reorg(depth)` replaces the last `depth`
 * blocks with a different branch (and can make it longer), which is exactly what a node does on a fork switch.
 */
export class FakeChain implements ChainSource {
  blocks: Block[] = [];
  private forks = 0;
  calls = { blockNumber: 0, headers: 0, logs: 0 };
  /** When set, the next `logs` call returns logs carrying this stale hash once (simulates a reorg mid-read). */
  staleOnce = false;

  constructor(private readonly seed = 1) {
    this.blocks.push({
      header: {
        number: 0,
        hash: hash(`genesis-${seed}`),
        parentHash: `0x${"0".repeat(64)}` as Hex,
        timestamp: 1_700_000_000,
      },
      logs: [],
    });
  }

  get head() {
    return this.blocks.length - 1;
  }

  mine(n = 1, density = 3) {
    for (let k = 0; k < n; k++) {
      const parent = this.blocks[this.blocks.length - 1]!.header;
      const number = parent.number + 1;
      const h = hash(`${parent.hash}-${number}-${this.forks}-${this.seed}`);
      const r = rng(Number.parseInt(h.slice(2, 10), 16));
      const header: BlockHeader = { number, hash: h, parentHash: parent.hash, timestamp: parent.timestamp + 2 };
      const logs: RawLog[] = [];
      const count = Math.floor(r() * (density + 1));
      for (let i = 0; i < count; i++) {
        const tx = keccak256(toHex(`${h}-tx-${i}`));
        if (r() < 0.6)
          logs.push(
            transferLog(
              header,
              i,
              tx,
              ADDRS[Math.floor(r() * 6)]!,
              ADDRS[Math.floor(r() * 6)]!,
              BigInt(Math.floor(r() * 1e6)) * 10n ** 12n,
            ),
          );
        else logs.push(swapLog(header, i, tx, r));
      }
      this.blocks.push({ header, logs });
    }
  }

  /** Drop the last `depth` blocks and mine `newLength` (default depth+1) blocks of a new branch. */
  reorg(depth: number, newLength = depth + 1, density = 3) {
    if (depth <= 0 || depth >= this.blocks.length) return;
    this.blocks.length -= depth;
    this.forks += 1;
    this.mine(newLength, density);
  }

  async blockNumber() {
    this.calls.blockNumber++;
    return this.head;
  }

  async headers(numbers: readonly number[]) {
    this.calls.headers++;
    return numbers.map((n) => {
      const b = this.blocks[n];
      if (!b) throw new Error(`no block ${n}`);
      return { ...b.header };
    });
  }

  async logs(f: { fromBlock: number; toBlock: number; address?: Hex[]; topics?: (Hex[] | null)[] }) {
    this.calls.logs++;
    const out: RawLog[] = [];
    for (let n = f.fromBlock; n <= Math.min(f.toBlock, this.head); n++) {
      for (const l of this.blocks[n]!.logs) {
        if (f.address && !f.address.includes(l.address)) continue;
        if (f.topics?.[0] && !f.topics[0].includes(l.topics[0]!)) continue;
        out.push(this.staleOnce ? { ...l, blockHash: hash("stale") } : { ...l });
      }
    }
    if (this.staleOnce && out.length) this.staleOnce = false;
    return out;
  }

  async txSenders(hashes: readonly Hex[]) {
    return new Map(hashes.map((h) => [h, ADDRS[Number.parseInt(h.slice(-2), 16) % 6]!] as const));
  }
}

function hash(s: string): Hex {
  return keccak256(toHex(s));
}

function transferLog(h: BlockHeader, i: number, tx: Hex, from: Hex, to: Hex, value: bigint): RawLog {
  const pad = (a: Hex) => `0x${a.slice(2).padStart(64, "0")}` as Hex;
  return {
    address: TOKEN,
    topics: [TOPIC.transfer, pad(from), pad(to)],
    data: encodeAbiParameters([{ type: "uint256" }], [value]),
    blockNumber: h.number,
    blockHash: h.hash,
    transactionHash: tx,
    logIndex: i,
  };
}

function swapLog(h: BlockHeader, i: number, tx: Hex, r: () => number): RawLog {
  const buy = r() < 0.5;
  const base = BigInt(Math.floor(r() * 1e4) + 1) * 10n ** 15n; // 0.001 … 10 TKN
  const price = 2 + r(); // 2..3 USD per TKN
  const quote = BigInt(Math.floor(Number(base / 10n ** 12n) * price)); // 6 decimals
  const amount0 = buy ? -base : base;
  const amount1 = buy ? quote : -quote;
  const sqrt = BigInt(Math.floor(Math.sqrt(price * 1e-12) * 2 ** 48)) * 2n ** 48n;
  const topics = encodeEventTopics({
    abi: [UNIV3_SWAP],
    eventName: "Swap",
    args: { sender: ADDRS[0], recipient: ADDRS[1 + (i % 5)] },
  });
  return {
    address: POOL,
    topics: topics as Hex[],
    data: encodeAbiParameters(
      [{ type: "int256" }, { type: "int256" }, { type: "uint160" }, { type: "uint128" }, { type: "int24" }],
      [amount0, amount1, sqrt, 10n ** 18n, 0],
    ),
    blockNumber: h.number,
    blockHash: h.hash,
    transactionHash: tx,
    logIndex: i,
  };
}

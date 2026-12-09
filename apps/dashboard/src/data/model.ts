import type { Hex, PoolMeta, SwapRow, TokenMeta } from "@chain-indexer/core/types";

/** Everything the token page draws, independent of where it came from. */
export interface TokenData {
  mode: "snapshot" | "live";
  chain: { id: number; name: string; explorer?: string };
  pool: PoolMeta;
  base: TokenMeta;
  quote: TokenMeta;
  swaps: SwapRow[];
  /** Holders as `[address, raw balance]`, plus a sentence saying what they are. */
  holders: { address: Hex; balance: string }[];
  holdersNote: string;
  /** Extra address links for the bubble map (transfers between addresses), when the source has them. */
  transferLinks: { a: Hex; b: Hex; weight: number }[];
  range: { fromBlock: number; toBlock: number };
  source: string;
  /** Changes whenever the underlying data changes (live mode polls it). */
  generation: string;
}

export interface SnapshotFile {
  version: 1;
  chain: { id: number; name: string; explorer: string };
  source: { rpc: string; takenAt: string; fromBlock: number; toBlock: number };
  pool: PoolMeta & { fee?: number };
  base: TokenMeta;
  quote: TokenMeta;
  swaps: [number, number, number, number, number, number, number, number, string][];
  holders: [number, string][];
  addresses: string[];
}

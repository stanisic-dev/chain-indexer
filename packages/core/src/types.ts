/** Shared domain types. Raw on-chain integers travel as decimal strings so they survive JSON and SQL unchanged. */

export type Hex = `0x${string}`;

export interface BlockHeader {
  number: number;
  hash: Hex;
  parentHash: Hex;
  timestamp: number;
}

/** The subset of an `eth_getLogs` entry the indexer relies on, with quantities already parsed. */
export interface RawLog {
  address: Hex;
  topics: Hex[];
  data: Hex;
  blockNumber: number;
  blockHash: Hex;
  transactionHash: Hex;
  logIndex: number;
}

/** Location shared by every derived row; `(block_number, log_index)` is the natural primary key. */
export interface RowKey {
  block_number: number;
  log_index: number;
}

export interface TransferRow extends RowKey {
  block_hash: Hex;
  tx_hash: Hex;
  timestamp: number;
  token: Hex;
  from_addr: Hex;
  to_addr: Hex;
  value: string;
}

export type SwapProtocol = "uniswap-v2" | "uniswap-v3";

export interface SwapRow extends RowKey {
  block_hash: Hex;
  tx_hash: Hex;
  timestamp: number;
  pool: Hex;
  protocol: SwapProtocol;
  sender: Hex;
  recipient: Hex;
  /** Who the swap is attributed to: `tx.from` when it was resolved, otherwise the recipient. */
  trader: Hex;
  /** Signed raw amounts from the pool's point of view (positive = the pool received the token). */
  amount0: string;
  amount1: string;
  /** Quote per base, decimal-adjusted. */
  price: number;
  /** Base amount the trader bought (+) or sold (−), decimal-adjusted. */
  base_amount: number;
  /** Absolute quote amount, decimal-adjusted. */
  quote_volume: number;
}

export interface ContractEventRow extends RowKey {
  block_hash: Hex;
  tx_hash: Hex;
  timestamp: number;
  contract: Hex;
  name: string;
  /** JSON object of decoded arguments, bigints as strings. */
  args: string;
}

export interface TokenMeta {
  address: Hex;
  symbol: string;
  decimals: number;
}

export interface PoolMeta {
  address: Hex;
  protocol: SwapProtocol;
  token0: TokenMeta;
  token1: TokenMeta;
  /** Which side is the "base" asset prices are quoted for. Defaults to token0. */
  base: 0 | 1;
}

export interface DecodedRows {
  transfers: TransferRow[];
  swaps: SwapRow[];
  events: ContractEventRow[];
}

export interface ReorgRecord {
  id?: number;
  detected_at: number;
  /** Last block both branches agree on. */
  ancestor: number;
  depth: number;
  old_head: number;
  old_hashes: string;
  new_hashes: string;
}

export const emptyRows = (): DecodedRows => ({ transfers: [], swaps: [], events: [] });

import type { Hex, SwapRow } from "@chain-indexer/core/types";
import type { SnapshotFile, TokenData } from "./model.js";

/** Expands the compact, address-interned snapshot into rows the analytics functions take. */
export function parseSnapshot(f: SnapshotFile): TokenData {
  if (f.version !== 1) throw new Error(`unsupported snapshot version ${String(f.version)}`);
  const A = f.addresses as Hex[];
  const at = (i: number) => {
    const a = A[i];
    if (!a) throw new Error(`snapshot references missing address #${i}`);
    return a;
  };
  const swaps: SwapRow[] = f.swaps.map(([b, i, ts, trader, sender, price, baseAmt, quoteVol, tx]) => ({
    block_number: b,
    log_index: i,
    block_hash: "0x" as Hex,
    tx_hash: tx as Hex,
    timestamp: ts,
    pool: f.pool.address,
    protocol: f.pool.protocol,
    sender: at(sender),
    recipient: at(trader),
    trader: at(trader),
    amount0: "0",
    amount1: "0",
    price,
    base_amount: baseAmt,
    quote_volume: quoteVol,
  }));
  return {
    mode: "snapshot",
    chain: f.chain,
    pool: f.pool,
    base: f.base,
    quote: f.quote,
    swaps,
    holders: f.holders.map(([i, bal]) => ({ address: at(i), balance: bal })),
    holdersNote: `${f.base.symbol} balances of the ${f.holders.length} most active traders, read with eth_call at block ${f.source.toBlock.toLocaleString("en-US")}`,
    transferLinks: [],
    range: { fromBlock: f.source.fromBlock, toBlock: f.source.toBlock },
    source: `${f.source.rpc} · taken ${f.source.takenAt.slice(0, 16).replace("T", " ")} UTC`,
    generation: `snapshot-${f.source.toBlock}`,
  };
}

export async function loadSnapshot(url: string, fetcher: typeof fetch = fetch): Promise<TokenData> {
  const r = await fetcher(url);
  if (!r.ok) throw new Error(`snapshot ${r.status}`);
  return parseSnapshot((await r.json()) as SnapshotFile);
}

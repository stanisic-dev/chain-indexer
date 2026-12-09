import { erc20TransferDecoder, uniswapV3SwapDecoder } from "@chain-indexer/core";
import { SqliteDb } from "../src/db.js";
import { Indexer, type IndexerOptions } from "../src/indexer.js";
import { StaticPoolResolver } from "../src/meta.js";
import { Store } from "../src/store.js";
import { POOL, POOL_META, TOKEN, type FakeChain } from "./fake-chain.js";

export const decoders = () => [erc20TransferDecoder([TOKEN]), uniswapV3SwapDecoder([POOL])];

export async function sqliteStore() {
  const s = new Store(new SqliteDb(":memory:"));
  await s.init();
  return s;
}

export function makeIndexer(chain: FakeChain, store: Store, opts: Partial<IndexerOptions> = {}) {
  return new Indexer(chain, store, decoders(), {
    startBlock: 1,
    batchSize: 7,
    reorgWindow: 16,
    resolveTxSenders: true,
    pools: new StaticPoolResolver([POOL_META]),
    ...opts,
  });
}

/** Steps until idle; returns how many reorgs were unwound on the way. */
export async function drain(ix: Indexer, max = 10_000) {
  let reorgs = 0;
  for (let i = 0; i < max; i++) {
    const r = await ix.step();
    if (r.kind === "reorg") reorgs++;
    if (r.kind === "idle" || r.kind === "done") return reorgs;
  }
  throw new Error("indexer did not settle");
}

/** Every derived row must sit on a block that is canonical right now, and nothing may be past the cursor. */
export async function assertCanonical(chain: FakeChain, store: Store) {
  const cursor = (await store.cursor()) ?? 0;
  for (const t of ["transfers", "swaps", "contract_events"]) {
    const rows = await store.db.all<{ block_number: unknown; block_hash: string }>(
      `SELECT block_number, block_hash FROM ${t}`,
    );
    for (const r of rows) {
      const b = Number(r.block_number);
      if (b > cursor) throw new Error(`${t}: row at ${b} beyond cursor ${cursor}`);
      const canon = chain.blocks[b]?.header.hash;
      if (canon !== r.block_hash) throw new Error(`${t}: row at ${b} has orphaned hash`);
    }
  }
  for (const h of await store.headers()) {
    if (chain.blocks[h.number]?.header.hash !== h.hash) throw new Error(`stored header ${h.number} is orphaned`);
  }
}

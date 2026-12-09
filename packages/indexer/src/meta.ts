import { META_ABI, type Hex, type PoolMeta, type SwapProtocol, type TokenMeta } from "@chain-indexer/core";
import { decodeFunctionResult, encodeFunctionData } from "viem";
import type { PoolResolver } from "./indexer.js";
import type { Store } from "./store.js";

export interface CallSource {
  ethCall(to: Hex, data: Hex): Promise<Hex>;
}

export interface PoolHint {
  protocol: SwapProtocol;
  /** Symbol (case-insensitive) or address of the asset prices are quoted for. */
  base?: string;
}

/**
 * Resolves pool metadata (token0/token1, symbols, decimals) with `eth_call`, persists it in the store and keeps it in
 * memory. Metadata is immutable for a pool, so it never needs reorg handling.
 */
export class RpcPoolResolver implements PoolResolver {
  private loaded = false;
  private readonly cache = new Map<Hex, PoolMeta>();
  private readonly tokens = new Map<Hex, TokenMeta>();

  constructor(
    private readonly rpc: CallSource,
    private readonly store: Store,
    private readonly hints: Record<string, PoolHint>,
  ) {}

  async resolve(address: Hex): Promise<PoolMeta | undefined> {
    const a = address.toLowerCase() as Hex;
    if (!this.loaded) {
      for (const p of await this.store.pools()) this.cache.set(p.address, p);
      this.loaded = true;
    }
    const hit = this.cache.get(a);
    if (hit) return hit;
    const hint = this.hints[a];
    if (!hint) return undefined;
    const [t0, t1] = await Promise.all([this.read<Hex>(a, "token0"), this.read<Hex>(a, "token1")]);
    const [token0, token1] = await Promise.all([this.token(t0), this.token(t1)]);
    const b = hint.base?.toLowerCase();
    const base: 0 | 1 = b && (b === token1.symbol.toLowerCase() || b === token1.address) ? 1 : 0;
    const meta: PoolMeta = { address: a, protocol: hint.protocol, token0, token1, base };
    await this.store.putPool(meta);
    this.cache.set(a, meta);
    return meta;
  }

  async token(address: Hex): Promise<TokenMeta> {
    const a = address.toLowerCase() as Hex;
    const hit = this.tokens.get(a);
    if (hit) return hit;
    const [symbol, decimals] = await Promise.all([
      this.read<string>(a, "symbol").catch(() => a.slice(0, 8)),
      this.read<number>(a, "decimals").catch(() => 18),
    ]);
    const t = { address: a, symbol, decimals: Number(decimals) };
    this.tokens.set(a, t);
    return t;
  }

  private async read<T>(to: Hex, fn: "token0" | "token1" | "symbol" | "decimals"): Promise<T> {
    const data = encodeFunctionData({ abi: META_ABI, functionName: fn });
    const out = await this.rpc.ethCall(to, data);
    const v = decodeFunctionResult({ abi: META_ABI, functionName: fn, data: out }) as unknown;
    return (fn === "token0" || fn === "token1" ? String(v).toLowerCase() : v) as T;
  }
}

/** A resolver over fixed metadata, for tests and for chains where `eth_call` is not wanted. */
export class StaticPoolResolver implements PoolResolver {
  private readonly m: Map<Hex, PoolMeta>;
  constructor(pools: readonly PoolMeta[]) {
    this.m = new Map(pools.map((p) => [p.address.toLowerCase() as Hex, p]));
  }
  async resolve(address: Hex) {
    return this.m.get(address.toLowerCase() as Hex);
  }
}

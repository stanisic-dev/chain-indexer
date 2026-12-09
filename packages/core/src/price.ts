import type { PoolMeta } from "./types.js";

const Q96 = 2n ** 96n;

/** Converts a raw integer amount to a float with `decimals` places. Precise enough for charts, never used for balances. */
export function toUnits(raw: bigint, decimals: number): number {
  const neg = raw < 0n;
  const abs = neg ? -raw : raw;
  const scale = 10n ** BigInt(decimals);
  const whole = abs / scale;
  const frac = abs % scale;
  const v = Number(whole) + Number(frac) / Number(scale);
  return neg ? -v : v;
}

/** token1 per token0 from a Uniswap V3 `sqrtPriceX96`, decimal-adjusted. */
export function priceFromSqrtX96(sqrtPriceX96: bigint, dec0: number, dec1: number): number {
  // price = (sqrt / 2^96)^2 · 10^(dec0 − dec1); split the division to keep precision in floats.
  const s = Number(sqrtPriceX96) / Number(Q96);
  return s * s * 10 ** (dec0 - dec1);
}

export interface SwapFigures {
  price: number;
  baseAmount: number;
  quoteVolume: number;
}

/**
 * Turns the pool-perspective signed deltas into trader-perspective figures for the pool's base asset.
 * `amount0`/`amount1` > 0 means the pool received that token (the trader sold it).
 */
export function swapFigures(pool: PoolMeta, amount0: bigint, amount1: bigint, sqrtPriceX96?: bigint): SwapFigures {
  const a0 = toUnits(amount0, pool.token0.decimals);
  const a1 = toUnits(amount1, pool.token1.decimals);
  let p01: number; // token1 per token0
  if (sqrtPriceX96 !== undefined && sqrtPriceX96 > 0n)
    p01 = priceFromSqrtX96(sqrtPriceX96, pool.token0.decimals, pool.token1.decimals);
  else p01 = a0 !== 0 ? Math.abs(a1 / a0) : 0;
  if (pool.base === 0) return { price: p01, baseAmount: -a0, quoteVolume: Math.abs(a1) };
  return { price: p01 > 0 ? 1 / p01 : 0, baseAmount: -a1, quoteVolume: Math.abs(a0) };
}

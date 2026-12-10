import { encodeFunctionData, parseUnits, type Hex } from "viem";
import { artifact } from "./artifacts.js";
import { devAccount, write, type Clients, type DemoMarket } from "./deploy.js";

/** Small deterministic PRNG (xorshift32), so a scenario replays the same way for the same seed. */
export function prng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 0x1_0000_0000;
  };
}

export type Action = "swap" | "transfer" | "stake" | "withdraw" | "skip";

/**
 * Drives activity on the demo market: swaps (with a slow drift and occasional size spikes), transfers between
 * traders and staking. `reorg(depth)` asks anvil to replace the last `depth` blocks with a different branch.
 */
export class Scenario {
  private readonly r: () => number;
  private drift = 0;
  readonly staked = new Map<number, bigint>();

  constructor(
    private readonly c: Clients,
    private readonly m: DemoMarket,
    seed = 1,
  ) {
    this.r = prng(seed);
  }

  private pick<T>(xs: readonly T[]): T {
    return xs[Math.floor(this.r() * xs.length)]!;
  }

  swapCall(trader: number): { to: Hex; data: Hex; from: Hex } {
    // Drift flips occasionally so the chart trends, then reverses.
    if (this.r() < 0.08) this.drift = this.r() < 0.5 ? -0.25 : 0.25;
    const buy = this.r() < 0.5 + this.drift;
    const whale = this.r() < 0.06;
    const size = (whale ? 400 + this.r() * 1_600 : 5 + this.r() * 120) * (0.6 + this.r());
    const amount = buy ? parseUnits((size * 2).toFixed(6), 6) : parseUnits(size.toFixed(6), 18);
    const data = encodeFunctionData({
      abi: artifact("DemoPool").abi,
      functionName: "swap",
      args: [!buy, amount, devAccount(trader).address],
    });
    return { from: devAccount(trader).address, to: this.m.pool, data };
  }

  /** One random action. A trader who cannot afford it (the tx reverts) is skipped, never fatal. */
  async tick(): Promise<Action> {
    try {
      return await this.act();
    } catch {
      return "skip";
    }
  }

  private async act(): Promise<Action> {
    const t = this.pick(this.m.traders);
    const x = this.r();
    if (x < 0.72) {
      const call = this.swapCall(t);
      const hash = await this.c
        .wallet(t)
        .sendTransaction({ account: devAccount(t), chain: null, to: call.to, data: call.data });
      // Automine answers with the hash before the block exists; without the receipt the last swap of a burst can
      // land after the caller has already read the head (the anvil reorg test saw exactly that on CI).
      await this.c.pub.waitForTransactionReceipt({ hash });
      return "swap";
    }
    if (x < 0.9) {
      const to = this.pick(this.m.traders.filter((o) => o !== t));
      const amount = parseUnits((10 + this.r() * 400).toFixed(4), 18);
      await write(this.c, t, this.m.base, "MockERC20", "transfer", [devAccount(to).address, amount]);
      return "transfer";
    }
    const staked = this.staked.get(t) ?? 0n;
    if (staked > 0n && x > 0.96) {
      await write(this.c, t, this.m.staking, "StakingRewards", "withdraw", [staked]);
      this.staked.set(t, 0n);
      return "withdraw";
    }
    const amount = parseUnits((50 + this.r() * 500).toFixed(2), 18);
    await write(this.c, t, this.m.staking, "StakingRewards", "stake", [amount]);
    this.staked.set(t, staked + amount);
    return "stake";
  }

  /**
   * Replaces the last `depth` blocks with a new branch carrying different swaps. The chain height stays the same,
   * so to the indexer this is indistinguishable from a real fork switch.
   */
  async reorg(depth: number, txs = depth): Promise<void> {
    const replacement = Array.from(
      { length: txs },
      (_, i) => [this.swapCall(this.pick(this.m.traders)), i % depth] as const,
    );
    await rpc(this.c, "anvil_reorg", [depth, replacement]);
    // Staking bookkeeping may now be off; withdrawals are clamped by reading the chain next time.
    this.staked.clear();
  }

  /** Reverts to a snapshot and re-mines a different, longer branch (the second way to force a reorg). */
  async snapshot(): Promise<Hex> {
    return rpc(this.c, "evm_snapshot", []);
  }

  async revert(id: Hex): Promise<void> {
    await rpc(this.c, "evm_revert", [id]);
    this.staked.clear();
  }
}

export async function rpc<T>(c: Clients, method: string, params: unknown[]): Promise<T> {
  return (await c.pub.request({ method: method as never, params: params as never })) as T;
}

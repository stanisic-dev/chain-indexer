import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  createPublicClient,
  createWalletClient,
  http,
  parseUnits,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { artifact, CONTRACTS_DIR } from "./artifacts.js";

/** Anvil's well-known development mnemonic. Only ever used against a local chain with chain id 31337. */
export const DEV_MNEMONIC = "test test test test test test test test test test test junk";
export const devAccount = (i: number) => mnemonicToAccount(DEV_MNEMONIC, { addressIndex: i });

export interface Clients {
  pub: PublicClient;
  wallet: (i: number) => WalletClient;
}

export function clients(url: string): Clients {
  const pub = createPublicClient({ chain: foundry, transport: http(url), pollingInterval: 250 }) as PublicClient;
  return { pub, wallet: (i) => createWalletClient({ account: devAccount(i), chain: foundry, transport: http(url) }) };
}

async function guard(pub: PublicClient) {
  const id = await pub.getChainId();
  if (id !== 31337) throw new Error(`refusing to deploy to chain ${id}: local anvil (31337) only`);
}

export async function deployContract(
  c: Clients,
  name: string,
  args: unknown[] = [],
  from = 0,
  file?: string,
): Promise<Hex> {
  await guard(c.pub);
  const a = artifact(name, file);
  const hash = await c
    .wallet(from)
    .deployContract({ abi: a.abi, bytecode: a.bytecode, args, account: devAccount(from), chain: foundry });
  const r = await c.pub.waitForTransactionReceipt({ hash });
  if (!r.contractAddress) throw new Error(`deploy of ${name} failed`);
  return r.contractAddress.toLowerCase() as Hex;
}

export async function write(c: Clients, from: number, address: Hex, name: string, fn: string, args: unknown[]) {
  const a = artifact(name);
  const hash = await c
    .wallet(from)
    .writeContract({ address, abi: a.abi, functionName: fn, args, account: devAccount(from), chain: foundry });
  const r = await c.pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${name}.${fn} reverted`);
  return r;
}

export interface DemoMarket {
  base: Hex;
  quote: Hex;
  pool: Hex;
  staking: Hex;
  vesting: Hex;
  traders: number[];
}

/**
 * Deploys a token pair (DEMO/dUSD), a DemoPool seeded at 2 dUSD per DEMO, a StakingRewards and a TokenVesting,
 * and funds dev accounts 1…9 as traders.
 */
export async function deployMarket(c: Clients): Promise<DemoMarket> {
  const base = await deployContract(c, "MockERC20", ["Demo Token", "DEMO", 18]);
  const quote = await deployContract(c, "MockERC20", ["Demo Dollar", "dUSD", 6]);
  const pool = await deployContract(c, "DemoPool", [base, quote]);
  const staking = await deployContract(c, "StakingRewards", [base, quote, 7n * 86_400n, devAccount(0).address]);
  const vesting = await deployContract(c, "TokenVesting", [base, devAccount(0).address]);
  const me = devAccount(0).address;
  await write(c, 0, base, "MockERC20", "mint", [me, parseUnits("10000000", 18)]);
  await write(c, 0, quote, "MockERC20", "mint", [me, parseUnits("20000000", 6)]);
  await write(c, 0, base, "MockERC20", "approve", [pool, 2n ** 255n]);
  await write(c, 0, quote, "MockERC20", "approve", [pool, 2n ** 255n]);
  await write(c, 0, pool, "DemoPool", "seed", [parseUnits("1000000", 18), parseUnits("2000000", 6)]);
  await write(c, 0, quote, "MockERC20", "approve", [staking, 2n ** 255n]);
  await write(c, 0, staking, "StakingRewards", "notifyRewardAmount", [parseUnits("50000", 6)]);
  await write(c, 0, base, "MockERC20", "approve", [vesting, 2n ** 255n]);
  const now = BigInt(Math.floor(Date.now() / 1000));
  await write(c, 0, vesting, "TokenVesting", "createVesting", [
    devAccount(1).address,
    parseUnits("250000", 18),
    now,
    0n,
    30n * 86_400n,
    true,
  ]);
  const traders = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  for (const t of traders) {
    // Uneven starting balances give the holder chart some shape.
    const units = BigInt(Math.round(2_000 * 1.9 ** t));
    await write(c, 0, base, "MockERC20", "mint", [devAccount(t).address, parseUnits(units.toString(), 18)]);
    await write(c, 0, quote, "MockERC20", "mint", [devAccount(t).address, parseUnits((units * 2n).toString(), 6)]);
    await write(c, t, base, "MockERC20", "approve", [pool, 2n ** 255n]);
    await write(c, t, quote, "MockERC20", "approve", [pool, 2n ** 255n]);
    await write(c, t, base, "MockERC20", "approve", [staking, 2n ** 255n]);
  }
  return { base, quote, pool, staking, vesting, traders };
}

const exec = promisify(execFile);

/** Runs contracts/script/DeployDemo.s.sol against a local anvil with `forge script --broadcast`. */
export async function runDeployScript(url: string): Promise<Record<string, Hex>> {
  await exec(
    process.env.FORGE_BIN ?? "forge",
    [
      "script",
      "script/DeployDemo.s.sol",
      "--rpc-url",
      url,
      "--broadcast",
      "--mnemonics",
      DEV_MNEMONIC,
      "--sender",
      devAccount(0).address,
      "--slow",
      "-q",
    ],
    { cwd: CONTRACTS_DIR, maxBuffer: 16 * 1024 * 1024 },
  );
  const run = JSON.parse(
    readFileSync(join(CONTRACTS_DIR, "broadcast/DeployDemo.s.sol/31337/run-latest.json"), "utf8"),
  ) as {
    transactions: { transactionType: string; contractName: string; contractAddress: Hex }[];
  };
  const created = run.transactions.filter((t) => t.transactionType === "CREATE");
  const names = ["stakeToken", "rewardToken", "vesting", "staking", "airdrop", "timelock"];
  return Object.fromEntries(
    created.map((t, i) => [names[i] ?? t.contractName, t.contractAddress.toLowerCase() as Hex]),
  );
}

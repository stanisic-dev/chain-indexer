import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Abi, Hex } from "viem";

/** Repository root, found from this file so the helpers work from any working directory. */
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
export const CONTRACTS_DIR = join(ROOT, "contracts");

export interface Artifact {
  abi: Abi;
  bytecode: Hex;
}

/** Reads a Foundry artifact from contracts/out (run `npm run contracts:build` first). */
export function artifact(name: string, file = `${name}.sol`): Artifact {
  const p = join(CONTRACTS_DIR, "out", file, `${name}.json`);
  if (!existsSync(p)) throw new Error(`missing artifact ${p} — run "npm run contracts:build"`);
  const j = JSON.parse(readFileSync(p, "utf8")) as { abi: Abi; bytecode: { object: Hex } };
  return { abi: j.abi, bytecode: j.bytecode.object };
}

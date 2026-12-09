import { encodeAbiParameters, encodeEventTopics, type AbiEvent } from "viem";
import { describe, expect, it } from "vitest";
import { ERC20_TRANSFER, SUITE_EVENTS, TOPIC, UNIV2_SWAP } from "../src/abis.js";
import {
  abiEventsDecoder,
  DecoderRegistry,
  erc20TransferDecoder,
  suiteEventsDecoder,
  uniswapV2SwapDecoder,
  type DecodeContext,
} from "../src/decoders.js";
import { priceFromSqrtX96, swapFigures, toUnits } from "../src/price.js";
import type { DecodedRows, Hex, PoolMeta, RawLog } from "../src/types.js";

const POOL = "0x00000000000000000000000000000000000000bb" as Hex;
const A = "0x0000000000000000000000000000000000000001" as Hex;
const B = "0x0000000000000000000000000000000000000002" as Hex;
const META: PoolMeta = {
  address: POOL,
  protocol: "uniswap-v2",
  token0: { address: A, symbol: "TKN", decimals: 18 },
  token1: { address: B, symbol: "USDC", decimals: 6 },
  base: 0,
};

const rows = (): DecodedRows => ({ transfers: [], swaps: [], events: [] });
const ctx = (from?: Hex): DecodeContext => ({
  timestamp: (n) => 1000 + n,
  pool: (a) => (a === POOL ? META : undefined),
  txFrom: () => from,
});
const log = (address: Hex, topics: Hex[], data: Hex): RawLog => ({
  address,
  topics,
  data,
  blockNumber: 7,
  blockHash: "0x07",
  transactionHash: "0xaa",
  logIndex: 3,
});

function v2Swap(in0: bigint, in1: bigint, out0: bigint, out1: bigint, addr = POOL) {
  const topics = encodeEventTopics({ abi: [UNIV2_SWAP], eventName: "Swap", args: { sender: A, to: B } }) as Hex[];
  const data = encodeAbiParameters(
    [{ type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }],
    [in0, in1, out0, out1],
  );
  return log(addr, topics, data);
}

describe("uniswapV2SwapDecoder", () => {
  it("turns in/out amounts into signed deltas and trader figures", () => {
    const out = rows();
    // Trader sells 1000 USDC for 2 TKN.
    uniswapV2SwapDecoder([POOL]).decode(
      v2Swap(0n, 1000_000000n, 2n * 10n ** 18n, 0n),
      ctx("0x0000000000000000000000000000000000000009"),
      out,
    );
    const s = out.swaps[0]!;
    expect(s).toMatchObject({
      protocol: "uniswap-v2",
      amount0: (-2n * 10n ** 18n).toString(),
      amount1: "1000000000",
      sender: A,
      recipient: B,
      trader: "0x0000000000000000000000000000000000000009",
      timestamp: 1007,
    });
    expect(s.price).toBeCloseTo(500);
    expect(s.base_amount).toBeCloseTo(2);
    expect(s.quote_volume).toBeCloseTo(1000);
  });

  it("falls back to the recipient as trader and skips unknown pools", () => {
    const out = rows();
    const d = uniswapV2SwapDecoder();
    d.decode(v2Swap(10n ** 18n, 0n, 0n, 400_000000n), ctx(), out);
    d.decode(v2Swap(1n, 0n, 0n, 1n, "0x00000000000000000000000000000000000000ee"), ctx(), out);
    expect(out.swaps).toHaveLength(1);
    expect(out.swaps[0]!.trader).toBe(B);
    expect(d.addresses).toBeUndefined();
  });
});

describe("abiEventsDecoder", () => {
  it("decodes suite events into JSON args with lower-cased hex", () => {
    const staked = SUITE_EVENTS.find((e) => e.name === "Staked")!;
    const topics = encodeEventTopics({ abi: [staked], eventName: "Staked", args: { account: A } }) as Hex[];
    const out = rows();
    const d = suiteEventsDecoder(["0x00000000000000000000000000000000000000CC"]);
    d.decode(
      log("0x00000000000000000000000000000000000000CC", topics, encodeAbiParameters([{ type: "uint256" }], [5n])),
      ctx(),
      out,
    );
    expect(out.events[0]).toMatchObject({ contract: "0x00000000000000000000000000000000000000cc", name: "Staked" });
    expect(JSON.parse(out.events[0]!.args)).toEqual({ account: A, amount: "5" });
    expect(d.addresses).toEqual(["0x00000000000000000000000000000000000000cc"]);
  });

  it("ignores selectors it does not know", () => {
    const out = rows();
    abiEventsDecoder("x", [ERC20_TRANSFER as AbiEvent]).decode(log(A, ["0x1234"], "0x"), ctx(), out);
    expect(out.events).toEqual([]);
  });
});

describe("DecoderRegistry", () => {
  it("routes by topic and address and reports decoder errors", () => {
    const transfers = erc20TransferDecoder([A]);
    const swaps = uniswapV2SwapDecoder([POOL]);
    const reg = new DecoderRegistry([transfers, swaps]);
    expect(reg.topics().sort()).toEqual([TOPIC.transfer, TOPIC.v2Swap].map((t) => t.toLowerCase()).sort());
    expect(reg.addresses()?.sort()).toEqual([A, POOL].sort());
    expect(new DecoderRegistry([transfers, uniswapV2SwapDecoder()]).addresses()).toBeUndefined();

    const good = v2Swap(0n, 1n, 1n, 0n);
    const bad = { ...v2Swap(0n, 1n, 1n, 0n), data: "0x01" as Hex };
    expect(reg.match(good)).toEqual([swaps]);
    expect(reg.match({ ...good, address: B })).toEqual([]);
    expect(reg.match({ ...good, topics: [] })).toEqual([]);

    const errors: string[] = [];
    const out = reg.decodeAll([good, bad], ctx(), rows(), (d) => errors.push(d.name));
    expect(out.swaps).toHaveLength(1);
    expect(errors).toEqual(["uniswap-v2-swap"]);
    // Without an error callback a broken log is simply skipped.
    expect(reg.decodeAll([bad], ctx(), rows()).swaps).toEqual([]);
  });
});

describe("price", () => {
  it("converts units with sign", () => {
    expect(toUnits(-1_500000n, 6)).toBe(-1.5);
    expect(toUnits(0n, 18)).toBe(0);
  });

  it("derives the price from sqrtPriceX96 and handles base = 1", () => {
    const sqrt = 2n ** 96n; // raw price 1
    expect(priceFromSqrtX96(sqrt, 18, 6)).toBeCloseTo(1e12);
    const q = { ...META, base: 1 as const };
    const f = swapFigures(q, -2n * 10n ** 18n, 1000_000000n);
    expect(f.price).toBeCloseTo(1 / 500);
    expect(f.baseAmount).toBeCloseTo(-1000);
    expect(f.quoteVolume).toBeCloseTo(2);
    expect(swapFigures(q, 0n, 0n)).toEqual({ price: 0, baseAmount: -0, quoteVolume: 0 });
    expect(swapFigures(META, 0n, 5n).price).toBe(0);
    expect(swapFigures(META, 10n ** 18n, -1n, sqrt).price).toBeCloseTo(1e12);
  });
});

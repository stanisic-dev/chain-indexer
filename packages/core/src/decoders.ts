import { decodeEventLog, toEventSelector, type AbiEvent } from "viem";
import { ERC20_TRANSFER, SUITE_EVENTS, TOPIC, UNIV2_SWAP, UNIV3_SWAP } from "./abis.js";
import { swapFigures } from "./price.js";
import type { DecodedRows, Hex, PoolMeta, RawLog } from "./types.js";

/** Everything a decoder may need besides the log itself. Resolved by the indexer before decoding, so decoders stay pure. */
export interface DecodeContext {
  timestamp(blockNumber: number): number;
  pool(address: Hex): PoolMeta | undefined;
  /** `tx.from` when the indexer resolved it. */
  txFrom(txHash: Hex): Hex | undefined;
}

/**
 * A decoder claims logs by `topic0` (and optionally by emitter address) and appends rows to the output.
 * Decoders must be deterministic: the same log always yields the same rows. That is what makes re-indexing
 * after a reorg idempotent.
 */
export interface Decoder {
  readonly name: string;
  readonly topics: readonly Hex[];
  /** When set, only logs from these emitters are decoded (lower-cased). */
  readonly addresses?: readonly Hex[];
  /** Pools whose metadata must be resolved before `decode` runs. */
  needsPool?: boolean;
  decode(log: RawLog, ctx: DecodeContext, out: DecodedRows): void;
}

const lc = (a: string) => a.toLowerCase() as Hex;
const base = (log: RawLog, ctx: DecodeContext) => ({
  block_number: log.blockNumber,
  log_index: log.logIndex,
  block_hash: log.blockHash,
  tx_hash: log.transactionHash,
  timestamp: ctx.timestamp(log.blockNumber),
});

export function erc20TransferDecoder(tokens?: readonly Hex[]): Decoder {
  return {
    name: "erc20-transfer",
    topics: [TOPIC.transfer],
    ...(tokens ? { addresses: tokens.map(lc) } : {}),
    decode(log, ctx, out) {
      // ERC-721 Transfer shares the selector but indexes the token id (4 topics). Skip it.
      if (log.topics.length !== 3) return;
      const ev = decodeEventLog({ abi: [ERC20_TRANSFER], topics: log.topics as [Hex, ...Hex[]], data: log.data });
      out.transfers.push({
        ...base(log, ctx),
        token: lc(log.address),
        from_addr: lc(ev.args.from),
        to_addr: lc(ev.args.to),
        value: ev.args.value.toString(),
      });
    },
  };
}

export function uniswapV2SwapDecoder(pools?: readonly Hex[]): Decoder {
  return {
    name: "uniswap-v2-swap",
    topics: [TOPIC.v2Swap],
    needsPool: true,
    ...(pools ? { addresses: pools.map(lc) } : {}),
    decode(log, ctx, out) {
      const pool = ctx.pool(lc(log.address));
      if (!pool) return;
      const { args } = decodeEventLog({ abi: [UNIV2_SWAP], topics: log.topics as [Hex, ...Hex[]], data: log.data });
      const amount0 = args.amount0In - args.amount0Out;
      const amount1 = args.amount1In - args.amount1Out;
      const f = swapFigures(pool, amount0, amount1);
      const recipient = lc(args.to);
      out.swaps.push({
        ...base(log, ctx),
        pool: pool.address,
        protocol: "uniswap-v2",
        sender: lc(args.sender),
        recipient,
        trader: ctx.txFrom(log.transactionHash) ?? recipient,
        amount0: amount0.toString(),
        amount1: amount1.toString(),
        price: f.price,
        base_amount: f.baseAmount,
        quote_volume: f.quoteVolume,
      });
    },
  };
}

export function uniswapV3SwapDecoder(pools?: readonly Hex[]): Decoder {
  return {
    name: "uniswap-v3-swap",
    topics: [TOPIC.v3Swap],
    needsPool: true,
    ...(pools ? { addresses: pools.map(lc) } : {}),
    decode(log, ctx, out) {
      const pool = ctx.pool(lc(log.address));
      if (!pool) return;
      const { args } = decodeEventLog({ abi: [UNIV3_SWAP], topics: log.topics as [Hex, ...Hex[]], data: log.data });
      const f = swapFigures(pool, args.amount0, args.amount1, args.sqrtPriceX96);
      const recipient = lc(args.recipient);
      out.swaps.push({
        ...base(log, ctx),
        pool: pool.address,
        protocol: "uniswap-v3",
        sender: lc(args.sender),
        recipient,
        trader: ctx.txFrom(log.transactionHash) ?? recipient,
        amount0: args.amount0.toString(),
        amount1: args.amount1.toString(),
        price: f.price,
        base_amount: f.baseAmount,
        quote_volume: f.quoteVolume,
      });
    },
  };
}

const jsonArgs = (args: unknown) =>
  JSON.stringify(args, (_k, v) =>
    typeof v === "bigint" ? v.toString() : typeof v === "string" && v.startsWith("0x") ? v.toLowerCase() : v,
  );

/** Decodes any event from an ABI list into the generic `contract_events` table. */
export function abiEventsDecoder(name: string, abi: readonly AbiEvent[], contracts?: readonly Hex[]): Decoder {
  const bySelector = new Map(abi.map((e) => [toEventSelector(e), e] as const));
  return {
    name,
    topics: [...bySelector.keys()],
    ...(contracts ? { addresses: contracts.map(lc) } : {}),
    decode(log, ctx, out) {
      const ev = bySelector.get(log.topics[0] as Hex);
      if (!ev) return;
      const decoded = decodeEventLog({ abi: [ev], topics: log.topics as [Hex, ...Hex[]], data: log.data });
      out.events.push({
        ...base(log, ctx),
        contract: lc(log.address),
        name: decoded.eventName,
        args: jsonArgs(decoded.args),
      });
    },
  };
}

export const suiteEventsDecoder = (contracts?: readonly Hex[]) =>
  abiEventsDecoder("suite-events", SUITE_EVENTS as unknown as AbiEvent[], contracts);

/** Routes a log to every decoder that claims it. Unknown logs are ignored. */
export class DecoderRegistry {
  private readonly byTopic = new Map<string, Decoder[]>();
  constructor(readonly decoders: readonly Decoder[]) {
    for (const d of decoders) {
      for (const t of d.topics) {
        const k = t.toLowerCase();
        const list = this.byTopic.get(k) ?? [];
        list.push(d);
        this.byTopic.set(k, list);
      }
    }
  }

  topics(): Hex[] {
    return [...this.byTopic.keys()] as Hex[];
  }

  /** Emitter addresses to put in the `eth_getLogs` filter, or undefined when any decoder accepts every address. */
  addresses(): Hex[] | undefined {
    if (this.decoders.some((d) => !d.addresses)) return undefined;
    return [...new Set(this.decoders.flatMap((d) => d.addresses ?? []))];
  }

  match(log: RawLog): Decoder[] {
    const list = this.byTopic.get((log.topics[0] ?? "").toLowerCase());
    if (!list) return [];
    const addr = log.address.toLowerCase();
    return list.filter((d) => !d.addresses || d.addresses.includes(addr as Hex));
  }

  decodeAll(
    logs: readonly RawLog[],
    ctx: DecodeContext,
    out: DecodedRows,
    onError?: (d: Decoder, log: RawLog, e: unknown) => void,
  ) {
    for (const log of logs) {
      for (const d of this.match(log)) {
        try {
          d.decode(log, ctx, out);
        } catch (e) {
          onError?.(d, log, e);
        }
      }
    }
    return out;
  }
}

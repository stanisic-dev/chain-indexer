import { buildSchema, graphql, type GraphQLSchema } from "graphql";
import type { ReadService } from "./service.js";

export const SDL = /* GraphQL */ `
  type Query {
    status: Status!
    pools: [Pool!]!
    swaps(pool: String!, first: Int, after: String): SwapPage!
    transfers(token: String!, first: Int, after: String): TransferPage!
    candles(pool: String!, interval: Int!): [Candle!]!
    topTraders(pool: String!, first: Int): [Trader!]!
    holders(token: String!, first: Int, after: String): HolderPage!
    activity(address: String!, first: Int, after: String): ActivityPage!
    reorgs(first: Int): [Reorg!]!
  }
  type Status {
    cursor: Int
    pools: Int!
    tip: Tip
  }
  type Tip {
    number: Int!
    hash: String!
    timestamp: Int!
  }
  type Token {
    address: String!
    symbol: String!
    decimals: Int!
  }
  type Pool {
    address: String!
    protocol: String!
    token0: Token!
    token1: Token!
    base: Int!
  }
  type Swap {
    blockNumber: Int!
    logIndex: Int!
    txHash: String!
    timestamp: Int!
    trader: String!
    price: Float!
    baseAmount: Float!
    quoteVolume: Float!
  }
  type SwapPage {
    items: [Swap!]!
    next: String
  }
  type Transfer {
    blockNumber: Int!
    logIndex: Int!
    txHash: String!
    timestamp: Int!
    from: String!
    to: String!
    value: String!
  }
  type TransferPage {
    items: [Transfer!]!
    next: String
  }
  type Candle {
    t: Int!
    o: Float!
    h: Float!
    l: Float!
    c: Float!
    v: Float!
    trades: Int!
  }
  type Trader {
    address: String!
    trades: Int!
    volume: Float!
    netBase: Float!
    netQuote: Float!
    buys: Int!
    sells: Int!
  }
  type Holder {
    address: String!
    balance: String!
    units: Float!
    share: Float!
  }
  type HolderPage {
    total: Int!
    items: [Holder!]!
    next: String
  }
  type Activity {
    kind: String!
    blockNumber: Int!
    logIndex: Int!
    txHash: String!
    timestamp: Int!
    counterparty: String!
    amount: String!
  }
  type ActivityPage {
    items: [Activity!]!
    next: String
  }
  type Reorg {
    id: Int!
    detectedAt: Int!
    ancestor: Int!
    depth: Int!
    oldHead: Int!
  }
`;

const MAX_QUERY_BYTES = 4_000;

type Args = Record<string, unknown>;
const row = <T extends { block_number: number; log_index: number; tx_hash: string }>(r: T) => ({
  ...r,
  blockNumber: r.block_number,
  logIndex: r.log_index,
  txHash: r.tx_hash,
});

/** A small read-only GraphQL facade over the same `ReadService` the REST routes use. */
export class GraphqlEndpoint {
  readonly schema: GraphQLSchema = buildSchema(SDL);
  private readonly root: Record<string, (a: Args) => unknown>;

  constructor(svc: ReadService) {
    this.root = {
      status: () => svc.status(),
      pools: () => svc.pools(),
      swaps: async (a) => {
        const p = await svc.swaps(String(a.pool), a.first, a.after as string | null);
        return {
          next: p.next,
          items: p.items.map((s) => ({ ...row(s), baseAmount: s.base_amount, quoteVolume: s.quote_volume })),
        };
      },
      transfers: async (a) => {
        const p = await svc.transfers(String(a.token), a.first, a.after as string | null);
        return { next: p.next, items: p.items.map((t) => ({ ...row(t), from: t.from_addr, to: t.to_addr })) };
      },
      candles: (a) => svc.candles(String(a.pool), Number(a.interval)),
      topTraders: (a) => svc.topTraders(String(a.pool), a.first),
      holders: (a) => svc.holders(String(a.token), a.first, a.after as string | null),
      activity: async (a) => {
        const p = await svc.activity(String(a.address), a.first, a.after as string | null);
        return { next: p.next, items: p.items.map(row) };
      },
      reorgs: async (a) =>
        (await svc.reorgs(a.first)).map((r) => ({
          id: r.id,
          detectedAt: r.detected_at,
          ancestor: r.ancestor,
          depth: r.depth,
          oldHead: r.old_head,
        })),
    };
  }

  async execute(query: unknown, variables?: unknown) {
    if (typeof query !== "string" || query.length === 0)
      return { status: 400, body: { errors: [{ message: "query is required" }] } };
    if (query.length > MAX_QUERY_BYTES) return { status: 413, body: { errors: [{ message: "query too large" }] } };
    if (/\bmutation\b|\bsubscription\b/.test(query))
      return { status: 400, body: { errors: [{ message: "read-only endpoint" }] } };
    const result = await graphql({
      schema: this.schema,
      source: query,
      rootValue: this.root,
      variableValues: (variables && typeof variables === "object" ? variables : undefined) as
        Record<string, unknown> | undefined,
    });
    return { status: result.errors && !result.data ? 400 : 200, body: result };
  }
}

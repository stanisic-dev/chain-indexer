/** One recorded observation of the node and the indexer (see tools/record-reorg.ts). */
export interface TraceBlock {
  n: number;
  h: string;
}
export type FrameKind = "mine" | "index" | "fork" | "detect" | "rollback" | "reindex" | "idle";
export interface TraceFrame {
  kind: FrameKind;
  title: string;
  detail: string;
  chain: TraceBlock[];
  orphan: TraceBlock[];
  stored: TraceBlock[];
  cursor: number | null;
  rows: { transfers: number; swaps: number };
  reorgs: number;
  /** Block headers the indexer keeps for ancestry checks. */
  window?: number;
  stale?: number[];
  ancestor?: number;
}
export interface Trace {
  version: 1;
  recordedAt: string;
  frames: TraceFrame[];
}

export type Cell = {
  n: number;
  h: string;
  state: "canon" | "orphan" | "stale" | "fresh" | "empty-slot";
  cursor: boolean;
};

/** Lays one frame out as three lanes over the same block numbers: node, orphaned branch, indexer store. */
export function lanes(f: TraceFrame, columns: number, prev?: TraceFrame) {
  const top = Math.max(f.chain.at(-1)?.n ?? 0, f.stored.at(-1)?.n ?? 0, f.orphan.at(-1)?.n ?? 0);
  const nums = Array.from({ length: columns }, (_, i) => top - columns + 1 + i).filter((n) => n >= 0);
  const chain = new Map(f.chain.map((b) => [b.n, b.h]));
  const orphan = new Map(f.orphan.map((b) => [b.n, b.h]));
  const stored = new Map(f.stored.map((b) => [b.n, b.h]));
  const before = new Map((prev?.stored ?? []).map((b) => [b.n, b.h]));
  const stale = new Set(f.stale ?? []);
  const cell = (n: number, h: string | undefined, state: Cell["state"], cursor = false): Cell =>
    h ? { n, h, state, cursor } : { n, h: "", state: "empty-slot", cursor };
  return {
    nums,
    node: nums.map((n) => cell(n, chain.get(n), "canon")),
    orphan: nums.map((n) => cell(n, orphan.get(n), "orphan")),
    store: nums.map((n) => {
      const h = stored.get(n);
      const state: Cell["state"] =
        h && (stale.has(n) || (chain.has(n) && chain.get(n) !== h))
          ? "stale"
          : h && f.kind !== "idle" && before.get(n) !== h
            ? "fresh"
            : "canon";
      return cell(n, h, state, f.cursor === n);
    }),
  };
}

export function validateTrace(t: unknown): Trace {
  const x = t as Trace;
  if (!x || x.version !== 1 || !Array.isArray(x.frames) || x.frames.length === 0) throw new Error("not a reorg trace");
  return x;
}

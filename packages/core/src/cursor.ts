/** Opaque keyset cursor over chain order `(block_number, log_index)`, newest first. */
export interface Cursor {
  b: number;
  i: number;
}

export function encodeCursor(c: Cursor): string {
  return btoa(`${c.b}:${c.i}`).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

export function decodeCursor(s: string | null | undefined): Cursor | undefined {
  if (!s) return undefined;
  try {
    const raw = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
    const m = /^(\d+):(\d+)$/.exec(raw);
    if (!m) return undefined;
    return { b: Number(m[1]), i: Number(m[2]) };
  } catch {
    return undefined;
  }
}

export interface Page<T> {
  items: T[];
  next: string | null;
}

/**
 * Pages a list already sorted newest-first: items strictly older than the cursor, `limit` of them.
 * The API does the same in SQL; the dashboard uses this over the static snapshot.
 */
export function pageNewestFirst<T extends { block_number: number; log_index: number }>(
  rows: readonly T[],
  limit: number,
  cursor?: Cursor,
): Page<T> {
  const from = cursor
    ? rows.findIndex((r) => r.block_number < cursor.b || (r.block_number === cursor.b && r.log_index < cursor.i))
    : 0;
  if (from < 0) return { items: [], next: null };
  const items = rows.slice(from, from + limit);
  const last = items[items.length - 1];
  const more = from + limit < rows.length;
  return { items, next: more && last ? encodeCursor({ b: last.block_number, i: last.log_index }) : null };
}

export function clampLimit(v: unknown, def = 50, max = 500): number {
  const n = typeof v === "string" ? Number.parseInt(v, 10) : typeof v === "number" ? v : NaN;
  if (!Number.isFinite(n) || n <= 0) return def;
  return Math.min(Math.floor(n), max);
}

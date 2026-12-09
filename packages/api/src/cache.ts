/** LRU of serialized responses keyed by request + data generation. A new block or a rollback changes the generation. */
export class ResponseCache {
  private readonly m = new Map<string, { body: string; etag: string }>();
  hits = 0;
  misses = 0;
  constructor(private readonly max = 500) {}

  get(key: string) {
    const v = this.m.get(key);
    if (v) {
      this.m.delete(key);
      this.m.set(key, v);
      this.hits++;
    } else this.misses++;
    return v;
  }

  set(key: string, body: string, etag: string) {
    this.m.set(key, { body, etag });
    if (this.m.size > this.max) this.m.delete(this.m.keys().next().value as string);
  }

  get size() {
    return this.m.size;
  }
}

/** FNV-1a, enough for a weak ETag. */
export function etagOf(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `W/"${(h >>> 0).toString(16)}-${s.length.toString(16)}"`;
}

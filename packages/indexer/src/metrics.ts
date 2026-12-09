/** A tiny Prometheus-style registry: counters and gauges with optional labels, rendered as text exposition. */
export class Metrics {
  private readonly counters = new Map<string, number>();
  private readonly gauges = new Map<string, number>();
  private readonly help = new Map<string, string>();

  constructor(private readonly prefix = "chain_indexer_") {}

  describe(name: string, help: string) {
    this.help.set(name, help);
    return this;
  }

  inc(name: string, by = 1, labels?: Record<string, string>) {
    const k = key(name, labels);
    this.counters.set(k, (this.counters.get(k) ?? 0) + by);
  }

  set(name: string, value: number, labels?: Record<string, string>) {
    this.gauges.set(key(name, labels), value);
  }

  get(name: string, labels?: Record<string, string>): number {
    const k = key(name, labels);
    return this.counters.get(k) ?? this.gauges.get(k) ?? 0;
  }

  snapshot(): Record<string, number> {
    return Object.fromEntries([...this.counters, ...this.gauges]);
  }

  render(): string {
    const lines: string[] = [];
    const emit = (m: Map<string, number>, type: string) => {
      const seen = new Set<string>();
      for (const [k, v] of [...m].sort(([a], [b]) => (a < b ? -1 : 1))) {
        const name = k.split("{")[0]!;
        if (!seen.has(name)) {
          seen.add(name);
          const h = this.help.get(name);
          if (h) lines.push(`# HELP ${this.prefix}${name} ${h}`);
          lines.push(`# TYPE ${this.prefix}${name} ${type}`);
        }
        lines.push(`${this.prefix}${k} ${v}`);
      }
    };
    emit(this.counters, "counter");
    emit(this.gauges, "gauge");
    return lines.join("\n") + "\n";
  }
}

function key(name: string, labels?: Record<string, string>) {
  if (!labels || Object.keys(labels).length === 0) return name;
  const l = Object.entries(labels)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, v]) => `${k}="${v.replace(/["\\\n]/g, "_")}"`)
    .join(",");
  return `${name}{${l}}`;
}

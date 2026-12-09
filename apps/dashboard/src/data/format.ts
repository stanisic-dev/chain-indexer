import { compact } from "@chain-indexer/core/analytics";

export const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

export function price(p: number): string {
  if (!Number.isFinite(p) || p === 0) return "—";
  if (p >= 1000) return p.toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 });
  if (p >= 1) return p.toFixed(4);
  return p.toPrecision(4);
}

export const money = (v: number, symbol: string) => `${compact(v)} ${symbol}`;

export function pct(v: number, digits = 2): string {
  const s = (v * 100).toFixed(digits);
  return `${v > 0 ? "+" : ""}${s}%`;
}

export function ago(ts: number, now = Date.now() / 1000): string {
  const d = Math.max(0, now - ts);
  if (d < 60) return `${Math.floor(d)}s ago`;
  if (d < 3600) return `${Math.floor(d / 60)}m ago`;
  if (d < 86_400) return `${Math.floor(d / 3600)}h ago`;
  return `${Math.floor(d / 86_400)}d ago`;
}

export function utc(ts: number): string {
  return new Date(ts * 1000).toISOString().slice(5, 16).replace("T", " ");
}

export function intervalLabel(sec: number): string {
  return sec >= 3600 ? `${sec / 3600}h` : `${sec / 60}m`;
}

/** Like `price`, but drops the decimals above 1,000 so two prices fit one stat tile. */
export function priceShort(p: number): string {
  return Number.isFinite(p) && p >= 1000 ? Math.round(p).toLocaleString("en-US") : price(p);
}

/** A duration in hours, readable at any scale: "42 s", "18 min", "5.2 h", "119 h". */
export function span(hours: number): string {
  if (hours < 1 / 60) return `${Math.round(hours * 3600)} s`;
  if (hours < 1) return `${Math.round(hours * 60)} min`;
  return hours < 10 ? `${hours.toFixed(1)} h` : `${Math.round(hours)} h`;
}

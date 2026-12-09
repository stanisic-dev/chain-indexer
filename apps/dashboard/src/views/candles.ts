import type { Candle } from "@chain-indexer/core/analytics";
import { compact } from "@chain-indexer/core/analytics";
import { price, utc } from "../data/format.js";
import { cssVar, esc, fitCanvas } from "../ui.js";

/** Canvas candlestick chart with a volume strip, price axis, time axis and a crosshair tooltip. */
export class CandleChart {
  private candles: Candle[] = [];
  private hover = -1;
  private readonly ro: ResizeObserver;
  private readonly onTheme = () => this.draw();

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly tip: HTMLElement,
    private quoteSymbol: string,
  ) {
    this.ro = new ResizeObserver(() => this.draw());
    this.ro.observe(canvas);
    addEventListener("themechange", this.onTheme);
    canvas.addEventListener("pointermove", (e) => this.onMove(e));
    canvas.addEventListener("pointerleave", () => {
      this.hover = -1;
      this.tip.style.display = "none";
      this.draw();
    });
  }

  destroy() {
    this.ro.disconnect();
    removeEventListener("themechange", this.onTheme);
  }

  set(candles: Candle[], quoteSymbol = this.quoteSymbol) {
    this.candles = candles;
    this.quoteSymbol = quoteSymbol;
    this.hover = -1;
    this.draw();
  }

  private geom(w: number, h: number) {
    const padL = 8;
    const padR = 64;
    const padT = 10;
    const axisH = 22;
    const volH = Math.round((h - axisH - padT) * 0.2);
    const priceH = h - axisH - padT - volH - 8;
    const n = Math.max(1, this.candles.length);
    const step = (w - padL - padR) / n;
    return { padL, padR, padT, axisH, volH, priceH, step };
  }

  private onMove(e: PointerEvent) {
    const r = this.canvas.getBoundingClientRect();
    const g = this.geom(r.width, r.height);
    const i = Math.floor((e.clientX - r.left - g.padL) / g.step);
    if (i < 0 || i >= this.candles.length) return;
    this.hover = i;
    const c = this.candles[i]!;
    const ch = c.c >= c.o ? "up" : "down";
    this.tip.innerHTML = `<div class="row"><span>Time (UTC)</span><b>${esc(utc(c.t))}</b></div>
      <div class="row"><span>Open</span><span class="num">${price(c.o)}</span></div>
      <div class="row"><span>High</span><span class="num">${price(c.h)}</span></div>
      <div class="row"><span>Low</span><span class="num">${price(c.l)}</span></div>
      <div class="row"><span>Close</span><span class="num ${ch}">${price(c.c)}</span></div>
      <div class="row"><span>Volume</span><span class="num">${compact(c.v)} ${esc(this.quoteSymbol)}</span></div>
      <div class="row"><span>Swaps</span><span class="num">${c.trades}</span></div>`;
    this.tip.style.display = "block";
    const x = e.clientX - r.left;
    const tw = this.tip.offsetWidth;
    this.tip.style.left = `${Math.min(Math.max(4, x + 14), r.width - tw - 4)}px`;
    this.tip.style.top = `12px`;
    if (x + 14 + tw > r.width - 4) this.tip.style.left = `${Math.max(4, x - tw - 14)}px`;
    this.draw();
  }

  draw() {
    const { ctx, w, h } = fitCanvas(this.canvas);
    ctx.clearRect(0, 0, w, h);
    const cs = this.candles;
    const g = this.geom(w, h);
    const up = cssVar("--buy");
    const down = cssVar("--sell");
    const grid = cssVar("--grid");
    const muted = cssVar("--muted");
    const accent2 = cssVar("--accent2");
    ctx.font = "11px Inter, ui-sans-serif, system-ui, sans-serif";
    if (cs.length === 0) {
      ctx.fillStyle = muted;
      ctx.textAlign = "center";
      ctx.fillText("No swaps in this range yet", w / 2, h / 2);
      return;
    }
    let lo = Infinity;
    let hi = -Infinity;
    let vmax = 0;
    for (const c of cs) {
      lo = Math.min(lo, c.l);
      hi = Math.max(hi, c.h);
      vmax = Math.max(vmax, c.v);
    }
    const padP = (hi - lo) * 0.06 || hi * 0.01 || 1;
    lo -= padP;
    hi += padP;
    const y = (p: number) => g.padT + ((hi - p) / (hi - lo)) * g.priceH;
    const volTop = g.padT + g.priceH + 8;
    // Grid + price axis.
    ctx.strokeStyle = grid;
    ctx.fillStyle = muted;
    ctx.lineWidth = 1;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const ticks = 5;
    // The last-price tag sits on the axis; axis labels it would cover are skipped.
    const tagY = cs.length ? y(cs[cs.length - 1]!.c) : -100;
    for (let i = 0; i <= ticks; i++) {
      const p = lo + ((hi - lo) * i) / ticks;
      const yy = Math.round(y(p)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(g.padL, yy);
      ctx.lineTo(w - g.padR, yy);
      ctx.stroke();
      if (Math.abs(yy - tagY) > 14) ctx.fillText(price(p), w - g.padR + 8, yy);
    }
    // Time axis: ~5 labels.
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    const every = Math.max(1, Math.ceil(cs.length / Math.max(2, Math.floor((w - g.padR) / 110))));
    for (let i = 0; i < cs.length; i += every) {
      const x = g.padL + (i + 0.5) * g.step;
      ctx.fillText(utc(cs[i]!.t).slice(6), x, h - 6);
    }
    // Candles + volume.
    const bw = Math.max(1, Math.min(14, g.step * 0.68));
    for (let i = 0; i < cs.length; i++) {
      const c = cs[i]!;
      const x = g.padL + (i + 0.5) * g.step;
      const col = c.c >= c.o ? up : down;
      ctx.strokeStyle = col;
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, y(c.h));
      ctx.lineTo(Math.round(x) + 0.5, y(c.l));
      ctx.stroke();
      const top = y(Math.max(c.o, c.c));
      const bh = Math.max(1, Math.abs(y(c.o) - y(c.c)));
      ctx.fillRect(x - bw / 2, top, bw, bh);
      const vh = vmax ? (c.v / vmax) * g.volH : 0;
      ctx.globalAlpha = 0.35;
      ctx.fillRect(x - bw / 2, volTop + g.volH - vh, bw, vh);
      ctx.globalAlpha = 1;
    }
    // Last price line.
    const last = cs[cs.length - 1]!;
    const ly = Math.round(y(last.c)) + 0.5;
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = accent2;
    ctx.beginPath();
    ctx.moveTo(g.padL, ly);
    ctx.lineTo(w - g.padR, ly);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = accent2;
    ctx.fillRect(w - g.padR + 2, ly - 9, g.padR - 4, 18);
    ctx.fillStyle = "#fff";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(price(last.c), w - g.padR + 6, ly);
    // Crosshair.
    if (this.hover >= 0) {
      const x = Math.round(g.padL + (this.hover + 0.5) * g.step) + 0.5;
      ctx.strokeStyle = muted;
      ctx.globalAlpha = 0.6;
      ctx.beginPath();
      ctx.moveTo(x, g.padT);
      ctx.lineTo(x, volTop + g.volH);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }
}

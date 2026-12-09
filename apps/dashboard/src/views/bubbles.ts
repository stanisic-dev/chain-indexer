import { compact } from "@chain-indexer/core/analytics";
import type { GraphLink, GraphNode } from "../data/derive.js";
import { short } from "../data/format.js";
import { layoutBubbles, radius, type LayoutNode } from "../data/layout.js";
import { cssVar, esc, fitCanvas } from "../ui.js";

/** Address bubble map on canvas: traders sized by volume and coloured by net direction, routers as hubs. */
export class BubbleMap {
  private nodes: GraphNode[] = [];
  private links: GraphLink[] = [];
  private placed: LayoutNode[] = [];
  private hover = -1;
  private size = { w: 0, h: 0 };
  private readonly ro: ResizeObserver;
  private readonly onTheme = () => this.draw();

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly tip: HTMLElement,
    private readonly onPick: (address: string) => void,
    private quote = "",
  ) {
    this.ro = new ResizeObserver(() => this.relayout());
    this.ro.observe(canvas);
    addEventListener("themechange", this.onTheme);
    canvas.addEventListener("pointermove", (e) => this.onMove(e));
    canvas.addEventListener("pointerleave", () => {
      this.hover = -1;
      this.tip.style.display = "none";
      this.draw();
    });
    canvas.addEventListener("click", () => {
      if (this.hover >= 0) this.onPick(this.placed[this.hover]!.id);
    });
  }

  destroy() {
    this.ro.disconnect();
    removeEventListener("themechange", this.onTheme);
  }

  set(nodes: GraphNode[], links: GraphLink[], quote: string) {
    this.nodes = nodes;
    this.links = links;
    this.quote = quote;
    this.size = { w: 0, h: 0 };
    this.relayout();
  }

  private relayout() {
    const r = this.canvas.getBoundingClientRect();
    if (r.width < 10) return;
    if (Math.abs(r.width - this.size.w) < 2 && Math.abs(r.height - this.size.h) < 2 && this.placed.length)
      return this.draw();
    this.size = { w: r.width, h: r.height };
    const maxV = Math.max(1, ...this.nodes.map((n) => n.volume));
    const scale = Math.min(1, Math.sqrt((r.width * r.height) / (900 * 460)));
    const sized = this.nodes.map((n) => ({
      id: n.id,
      r: radius(n.volume, maxV, 6 * Math.max(0.7, scale), (n.kind === "router" ? 34 : 40) * scale),
    }));
    this.placed = layoutBubbles(sized, this.links, r.width, r.height);
    this.draw();
  }

  private onMove(e: PointerEvent) {
    const r = this.canvas.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    let hit = -1;
    for (let i = this.placed.length - 1; i >= 0; i--) {
      const p = this.placed[i]!;
      if (Math.hypot(p.x - x, p.y - y) <= p.r + 2) {
        hit = i;
        break;
      }
    }
    this.canvas.style.cursor = hit >= 0 ? "pointer" : "default";
    if (hit !== this.hover) {
      this.hover = hit;
      this.draw();
    }
    if (hit < 0) {
      this.tip.style.display = "none";
      return;
    }
    const n = this.nodes[hit]!;
    const p = this.placed[hit]!;
    this.tip.innerHTML =
      n.kind === "router"
        ? `<div class="row"><span>Router / contract</span><b class="mono">${esc(short(n.id))}</b></div><div class="row"><span>Routed volume</span><span class="num">${compact(n.volume)} ${esc(this.quote)}</span></div>`
        : `<div class="row"><span>Trader</span><b class="mono">${esc(short(n.id))}</b></div><div class="row"><span>Volume</span><span class="num">${compact(n.volume)} ${esc(this.quote)}</span></div><div class="row"><span>Swaps</span><span class="num">${n.trades}</span></div><div class="row"><span>Net</span><span class="num ${n.net >= 0 ? "up" : "down"}">${n.net >= 0 ? "bought" : "sold"} ${compact(Math.abs(n.net))}</span></div>`;
    this.tip.style.display = "block";
    const tw = this.tip.offsetWidth;
    const th = this.tip.offsetHeight;
    let left = p.x + p.r + 10;
    if (left + tw > r.width - 4) left = p.x - p.r - 10 - tw;
    this.tip.style.left = `${Math.max(4, left)}px`;
    this.tip.style.top = `${Math.min(Math.max(4, p.y - th / 2), r.height - th - 4)}px`;
  }

  draw() {
    const { ctx, w, h } = fitCanvas(this.canvas);
    ctx.clearRect(0, 0, w, h);
    const buy = cssVar("--buy");
    const sell = cssVar("--sell");
    const router = cssVar("--accent2");
    const line = cssVar("--muted");
    const text = cssVar("--text");
    const idx = new Map(this.placed.map((p, i) => [p.id, i]));
    const maxW = Math.max(1, ...this.links.map((l) => l.weight));
    for (const l of this.links) {
      const a = this.placed[idx.get(l.a) ?? -1];
      const b = this.placed[idx.get(l.b) ?? -1];
      if (!a || !b) continue;
      const hot = this.hover >= 0 && (this.placed[this.hover]!.id === l.a || this.placed[this.hover]!.id === l.b);
      ctx.strokeStyle = line;
      ctx.globalAlpha = hot ? 0.75 : 0.18;
      ctx.lineWidth = 0.6 + 2.4 * Math.sqrt(l.weight / maxW);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.font = "600 10.5px ui-monospace, Menlo, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    this.placed.forEach((p, i) => {
      const n = this.nodes[i]!;
      const col = n.kind === "router" ? router : n.net >= 0 ? buy : sell;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fillStyle = col;
      ctx.globalAlpha = i === this.hover ? 0.55 : 0.28;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.lineWidth = i === this.hover ? 2.4 : 1.3;
      ctx.strokeStyle = col;
      ctx.stroke();
      if (p.r >= 22) {
        ctx.fillStyle = text;
        ctx.fillText(n.id.slice(0, 6), p.x, p.y);
      }
    });
  }
}

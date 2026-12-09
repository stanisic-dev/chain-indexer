import { ago } from "../data/format.js";
import { lanes, type Cell, type FrameKind, type Trace } from "../data/trace.js";
import { icon } from "../icons.js";
import { esc, h, panelHead } from "../ui.js";

const KIND_ICON: Record<FrameKind, string> = {
  mine: icon.blocks,
  index: icon.database,
  fork: icon.fork,
  detect: icon.alert,
  rollback: icon.rollback,
  reindex: icon.check,
  idle: icon.check,
};

export interface ApiReorg {
  id?: number;
  detected_at: number;
  ancestor: number;
  depth: number;
  old_head: number;
}

/**
 * Plays back a recorded run of the indexer across two real forks on anvil: the node's chain, the branch that got
 * orphaned, and what the indexer has stored, step by step. In live mode it also lists the reorgs the API recorded.
 */
export class ReorgView {
  readonly el = h("div", "grid");
  private i = 0;
  private timer?: ReturnType<typeof setInterval>;
  private trace?: Trace;
  private cols = 12;
  private readonly onResize = () => {
    const c = this.columns();
    if (c !== this.cols) {
      this.cols = c;
      this.draw();
    }
  };

  constructor() {
    addEventListener("resize", this.onResize);
  }

  destroy() {
    this.pause();
    removeEventListener("resize", this.onResize);
  }

  private columns() {
    const w = this.el.clientWidth || innerWidth;
    return w >= 1100 ? 12 : w >= 760 ? 9 : w >= 520 ? 7 : 5;
  }

  render(trace: Trace) {
    this.trace = trace;
    this.el.innerHTML = `
      <section class="panel span-8" aria-label="Reorg visualiser">
        ${panelHead("Reorg visualiser", icon.fork, `<span class="muted step-count" id="rv-count"></span>`, true)}
        <div class="rv-controls" role="group" aria-label="Playback">
          <button class="btn" type="button" id="rv-restart" aria-label="Restart">${icon.restart}</button>
          <button class="btn" type="button" id="rv-prev" aria-label="Previous step">${icon.prev}</button>
          <button class="btn primary" type="button" id="rv-play"></button>
          <button class="btn" type="button" id="rv-next" aria-label="Next step">${icon.next}</button>
          <div class="rv-progress" aria-hidden="true"><i id="rv-bar"></i></div>
        </div>
        <div id="rv-lanes"></div>
        <div class="rv-legend legend">
          <span><i style="background:var(--accent)"></i>canonical</span>
          <span><i style="background:var(--sell)"></i>orphaned / stale</span>
          <span><i style="background:var(--buy)"></i>just written</span>
          <span><i style="background:var(--accent2)"></i>indexer cursor</span>
        </div>
        <p class="panel-note">Each block shows its number and the first four hex digits of its hash. The indexer keeps a window of recent hashes, so it can tell that block 66 on the node is no longer the block 66 it stored.</p>
      </section>
      <section class="panel span-4" aria-label="Current step">
        ${panelHead("What the indexer did", icon.info)}
        <div id="rv-now" aria-live="polite"></div>
        <div class="rv-kpis" id="rv-kpis"></div>
      </section>
      <section class="panel span-12" aria-label="Step log">
        ${panelHead("Step log", icon.blocks, "", true)}
        <ol class="rv-log" id="rv-log"></ol>
        <p class="panel-note">Recorded ${esc(new Date(trace.recordedAt).toUTCString())} by <code>tools/record-reorg.ts</code>: a real indexer against a local anvil node, forked with <code>anvil_reorg</code> and <code>evm_revert</code>. Every frame is the node's chain and the indexer's own table at that moment.</p>
      </section>
      <section class="panel span-12" aria-label="Reorgs recorded by the API" id="rv-api" hidden></section>`;
    const q = <T extends HTMLElement>(s: string) => this.el.querySelector<T>(s)!;
    q("#rv-restart").addEventListener("click", () => this.go(0));
    q("#rv-prev").addEventListener("click", () => this.go(this.i - 1));
    q("#rv-next").addEventListener("click", () => this.go(this.i + 1));
    q("#rv-play").addEventListener("click", () => (this.timer ? this.pause() : this.play()));
    q("#rv-log").addEventListener("click", (e) => {
      const li = (e.target as HTMLElement).closest<HTMLElement>("[data-i]");
      if (li) this.go(Number(li.dataset.i));
    });
    q("#rv-log").innerHTML = trace.frames
      .map(
        (f, i) =>
          `<li data-i="${i}" tabindex="0"><span class="chip-ico k-${f.kind}">${KIND_ICON[f.kind]}</span><div><div class="t">${esc(f.title)}</div><div class="d">${esc(f.detail)}</div></div></li>`,
      )
      .join("");
    q("#rv-log").addEventListener("keydown", (e) => {
      const li = (e.target as HTMLElement).closest<HTMLElement>("[data-i]");
      if (li && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        this.go(Number(li.dataset.i));
      }
    });
    this.cols = this.columns();
    this.go(0);
  }

  /** Shows the reorgs a running API recorded (live mode); hidden otherwise. */
  setApiReorgs(items: ApiReorg[] | null) {
    const box = this.el.querySelector<HTMLElement>("#rv-api");
    if (!box) return;
    box.hidden = items === null;
    if (items === null) return;
    box.innerHTML = `${panelHead("Live reorg log", icon.rollback)}
      ${
        items.length
          ? `<div class="table-scroll"><table class="tbl"><thead><tr><th><span class="th">${icon.rollback}#</span></th><th><span class="th">${icon.live}Detected</span></th><th><span class="th">${icon.server}Old head</span></th><th><span class="th">${icon.check}Common ancestor</span></th><th><span class="th">${icon.fork}Depth</span></th></tr></thead><tbody>${items
              .map(
                (r) =>
                  `<tr><td>${r.id ?? ""}</td><td>${esc(ago(r.detected_at))}</td><td>${r.old_head}</td><td>${r.ancestor}</td><td>${r.depth}</td></tr>`,
              )
              .join("")}</tbody></table></div>`
          : `<div class="empty">${icon.info}<span>No reorg yet. The seeded scenario forks the local chain every minute or so.</span></div>`
      }`;
  }

  play() {
    if (!this.trace) return;
    if (this.i >= this.trace.frames.length - 1) this.go(0);
    this.timer = setInterval(() => {
      if (this.i >= this.trace!.frames.length - 1) return this.pause();
      this.go(this.i + 1);
    }, 1700);
    this.drawPlay();
  }

  pause() {
    clearInterval(this.timer);
    this.timer = undefined;
    this.drawPlay();
  }

  go(i: number) {
    if (!this.trace) return;
    this.i = Math.max(0, Math.min(this.trace.frames.length - 1, i));
    this.draw();
  }

  private drawPlay() {
    const b = this.el.querySelector<HTMLButtonElement>("#rv-play");
    if (b) b.innerHTML = this.timer ? `${icon.pause}Pause` : `${icon.play}Play`;
  }

  private draw() {
    const t = this.trace!;
    const f = t.frames[this.i]!;
    const L = lanes(f, this.cols, t.frames[this.i - 1]);
    const blk = (c: Cell) =>
      c.state === "empty-slot"
        ? `<div class="blk empty-slot${c.cursor ? " cursor" : ""}"><div class="n">${c.n}</div><div class="h">—</div></div>`
        : `<div class="blk ${c.state}${c.cursor ? " cursor" : ""}" title="block ${c.n} ${esc(c.h)}"><div class="n">${c.n}</div><div class="h">${esc(c.h.slice(2, 6))}</div></div>`;
    const lane = (name: string, ico: string, cells: Cell[], note = "") =>
      `<div class="rv-lane"><div class="lane-name">${ico}${esc(name)}</div><div class="rv-chain" style="grid-template-columns:repeat(${cells.length},minmax(0,1fr))">${
        note ? `<div class="rv-note" style="grid-column:1/-1">${esc(note)}</div>` : cells.map(blk).join("")
      }</div></div>`;
    const hasOrphan = L.orphan.some((c) => c.state === "orphan");
    this.el.querySelector("#rv-lanes")!.innerHTML =
      lane("Node (canonical)", icon.server, L.node) +
      lane("Orphaned branch", icon.fork, L.orphan, hasOrphan ? "" : "No fork in progress") +
      lane("Indexer store", icon.database, L.store);
    this.el.querySelector("#rv-count")!.textContent = `step ${this.i + 1} / ${t.frames.length}`;
    (this.el.querySelector("#rv-bar") as HTMLElement).style.width = `${((this.i + 1) / t.frames.length) * 100}%`;
    this.el.querySelector<HTMLButtonElement>("#rv-prev")!.disabled = this.i === 0;
    this.el.querySelector<HTMLButtonElement>("#rv-next")!.disabled = this.i === t.frames.length - 1;
    this.drawPlay();
    this.el.querySelector("#rv-now")!.innerHTML =
      `<div class="rv-now k-${f.kind}"><span class="chip-ico">${KIND_ICON[f.kind]}</span><div><div class="t">${esc(f.title)}</div><div class="d">${esc(f.detail)}</div></div></div>`;
    const head = f.chain.at(-1);
    const kpi = (ico: string, k: string, v: string) =>
      `<div class="stat"><span class="chip-ico">${ico}</span><div style="min-width:0"><div class="k">${esc(k)}</div><div class="v">${v}</div></div></div>`;
    this.el.querySelector("#rv-kpis")!.innerHTML =
      kpi(icon.server, "Node head", head ? String(head.n) : "—") +
      kpi(icon.database, "Indexer cursor", f.cursor === null ? "not started" : String(f.cursor)) +
      kpi(icon.swaps, "Swap rows", f.rows.swaps.toLocaleString("en-US")) +
      kpi(icon.users, "Transfer rows", f.rows.transfers.toLocaleString("en-US")) +
      kpi(icon.rollback, "Reorgs handled", String(f.reorgs)) +
      kpi(icon.blocks, "Window headers", String(f.window ?? f.stored.length));
    this.el.querySelectorAll<HTMLElement>("#rv-log li").forEach((li, i) => {
      li.classList.toggle("done", i < this.i);
      li.classList.toggle("current", i === this.i);
      if (i === this.i) li.setAttribute("aria-current", "step");
      else li.removeAttribute("aria-current");
    });
  }
}

import { compact, topTraders } from "@chain-indexer/core/analytics";
import { autoInterval, bubbleData, candles, holders, summarize, traders, whales } from "../data/derive.js";
import { ago, intervalLabel, money, pct, price, priceShort, short, span } from "../data/format.js";
import type { TokenData } from "../data/model.js";
import { icon } from "../icons.js";
import { esc, h, openModal, panelHead } from "../ui.js";
import { BubbleMap } from "./bubbles.js";
import { CandleChart } from "./candles.js";

const INTERVALS = [60, 300, 900, 3600, 14_400];
const WHALE_SHARES = [
  { label: "Top 1%", v: 0.01 },
  { label: "Top 3%", v: 0.03 },
  { label: "Top 10%", v: 0.1 },
];

/** The token page: pool header, stats, candles, whale feed, bubble map, holders and top traders. */
export class TokenView {
  readonly el = h("div", "grid");
  private chart?: CandleChart;
  private bubbles?: BubbleMap;
  private interval = 3600;
  private whaleShare = 0.03;
  private data?: TokenData;
  private intervalPicked = false;

  destroy() {
    this.chart?.destroy();
    this.bubbles?.destroy();
  }

  render(d: TokenData) {
    const first = !this.data;
    this.data = d;
    if (!this.intervalPicked) this.interval = autoInterval(d.swaps, INTERVALS, 90);
    if (first) this.build();
    this.update();
  }

  private build() {
    this.el.innerHTML = `
      <section class="panel span-12" id="pool"></section>
      <section class="panel span-8" aria-label="Price candles">
        ${panelHead("Price from swaps", icon.candles, `<div class="seg" id="intervals" role="group" aria-label="Candle interval"></div>`)}
        <div class="chart-wrap"><canvas id="candles" aria-label="Candlestick chart" role="img"></canvas><div class="tip" id="candle-tip"></div></div>
        <p class="panel-note" id="candle-note"></p>
      </section>
      <section class="panel span-4" aria-label="Whale feed">
        ${panelHead("Whale feed", icon.whale, `<div class="seg" id="whale-seg" role="group" aria-label="Whale threshold"></div>`, true)}
        <ul class="feed" id="whales"></ul>
      </section>
      <section class="panel span-7" aria-label="Address bubble map">
        ${panelHead("Address bubble map", icon.bubbles, `<div class="legend"><span><i style="background:var(--buy)"></i>net buyer</span><span><i style="background:var(--sell)"></i>net seller</span><span><i style="background:var(--accent2)"></i>router</span></div>`)}
        <div class="bubble-wrap"><canvas id="bubbles" aria-label="Bubble map of the busiest addresses" role="img"></canvas><div class="tip" id="bubble-tip"></div></div>
        <p class="panel-note">Bubble size is traded volume. Lines join a trader to the router contracts it swapped through. Click a bubble to see that address.</p>
      </section>
      <section class="panel span-5" aria-label="Holder distribution">
        ${panelHead("Holder distribution", icon.holders, "", true)}
        <div class="bars" id="dist"></div>
        <h3 class="muted" style="font-size:12.5px;font-weight:600;margin:16px 0 8px">Largest holders</h3>
        <div class="bars" id="top-holders"></div>
        <p class="panel-note" id="holders-note"></p>
      </section>
      <section class="panel span-12" aria-label="Top traders">
        ${panelHead("Top traders by volume", icon.trophy)}
        <div class="table-scroll"><table class="tbl" id="traders"></table></div>
      </section>`;
    const seg = this.el.querySelector<HTMLElement>("#intervals")!;
    for (const iv of INTERVALS) {
      const b = h("button", "", intervalLabel(iv));
      b.type = "button";
      b.dataset.iv = String(iv);
      b.addEventListener("click", () => {
        this.interval = iv;
        this.intervalPicked = true;
        this.update();
      });
      seg.append(b);
    }
    const ws = this.el.querySelector<HTMLElement>("#whale-seg")!;
    for (const s of WHALE_SHARES) {
      const b = h("button", "", s.label);
      b.type = "button";
      b.dataset.v = String(s.v);
      b.addEventListener("click", () => {
        this.whaleShare = s.v;
        this.update();
      });
      ws.append(b);
    }
    this.chart = new CandleChart(this.el.querySelector("#candles")!, this.el.querySelector("#candle-tip")!, "");
    this.bubbles = new BubbleMap(this.el.querySelector("#bubbles")!, this.el.querySelector("#bubble-tip")!, (a) =>
      this.showAddress(a),
    );
    this.el.addEventListener("click", (e) => {
      const t = (e.target as HTMLElement).closest<HTMLElement>("[data-addr]");
      if (t) this.showAddress(t.dataset.addr!);
    });
  }

  private update() {
    const d = this.data!;
    const s = summarize(d.swaps);
    const q = d.quote.symbol;
    const pair = `${d.base.symbol} / ${q}`;
    const live = d.mode === "live" ? `<span class="pill live">${icon.live}live</span>` : "";
    this.el.querySelector("#pool")!.innerHTML = `
      <div class="pool">
        <span class="pair">${esc(pair)}</span>
        <div class="pills">
          <span class="pill">${icon.blocks}${esc(d.chain.name)}</span>
          <span class="pill">${icon.swaps}${esc(d.pool.protocol === "uniswap-v3" ? "Uniswap V3" : "Uniswap V2")}${"fee" in d.pool ? ` · ${Number((d.pool as { fee: number }).fee) / 10_000}%` : ""}</span>
          <span class="pill">${icon.database}blocks ${d.range.fromBlock.toLocaleString("en-US")} – ${d.range.toBlock.toLocaleString("en-US")}</span>
          ${live}
        </div>
        <div class="source">pool <button class="linkish" data-addr="${esc(d.pool.address)}" aria-label="Pool address">${esc(short(d.pool.address))}</button><br>${esc(d.source)}</div>
      </div>
      <div class="stats">
        ${stat(icon.price, `Last price (${q})`, price(s.last))}
        ${stat(icon.change, "Change over range", `<span class="${s.change >= 0 ? "up" : "down"}">${pct(s.change)}</span>`)}
        ${stat(icon.candles, "Range high / low", `${priceShort(s.high)} / ${priceShort(s.low)}`)}
        ${stat(icon.volume, "Volume", money(s.volume, q))}
        ${stat(icon.swaps, "Swaps", s.swaps.toLocaleString("en-US"))}
        ${stat(icon.users, "Traders", s.traders.toLocaleString("en-US"))}
      </div>`;

    // Candles.
    this.el
      .querySelectorAll<HTMLButtonElement>("#intervals button")
      .forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.iv) === this.interval)));
    const cs = candles(d, this.interval);
    this.chart!.set(cs, q);
    this.el.querySelector("#candle-note")!.textContent =
      `${cs.length} ${cs.length === 1 ? "candle" : "candles"} of ${intervalLabel(this.interval)}, built from ${s.swaps.toLocaleString("en-US")} decoded Swap events over ${span(s.hours)}. Prices are ${q} per ${d.base.symbol}; volume bars are ${q}.`;

    // Whales.
    this.el
      .querySelectorAll<HTMLButtonElement>("#whale-seg button")
      .forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.v) === this.whaleShare)));
    const w = whales(d, this.whaleShare, 40);
    const explorer = d.chain.explorer;
    this.el.querySelector("#whales")!.innerHTML = w.items.length
      ? w.items
          .map(
            (x) => `<li>
          <span class="side ${x.side}" title="${x.side}">${x.side === "buy" ? icon.buy : icon.sell}</span>
          <div class="main">
            <div class="l1"><b class="num">${compact(x.base)} ${esc(d.base.symbol)}</b><span class="muted num">${compact(x.quote)} ${esc(q)}</span></div>
            <div class="l2"><button class="linkish" data-addr="${esc(x.trader)}">${esc(short(x.trader))}</button><span class="num">@ ${price(x.price)}</span></div>
          </div>
          <div class="right"><div>${esc(ago(x.timestamp, d.mode === "live" ? Date.now() / 1000 : (d.swaps[d.swaps.length - 1]?.timestamp ?? 0)))}</div>
          ${explorer && x.tx_hash.length > 4 ? `<a class="hide-sm" href="${esc(explorer)}/tx/${esc(x.tx_hash)}" target="_blank" rel="noopener" aria-label="Open transaction">${icon.external}</a>` : ""}</div>
        </li>`,
          )
          .join("") +
        (w.widened
          ? `<li class="feed-note">${icon.info}<span>Few swaps so far: showing every swap of at least ${compact(w.threshold)} ${esc(q)}.</span></li>`
          : "")
      : `<li class="empty">${icon.info}<span>No swaps above the threshold yet.</span></li>`;

    // Bubble map.
    const g = bubbleData(d);
    this.bubbles!.set(g.nodes, g.links, q);

    // Holders.
    const hs = holders(d);
    const maxShare = Math.max(0.0001, ...hs.distribution.map((b) => b.share));
    this.el.querySelector("#dist")!.innerHTML = hs.distribution.length
      ? hs.distribution
          .map(
            (b) =>
              `<div class="bar-row"><span class="label">${esc(b.label)}</span><div class="bar" title="${(b.share * 100).toFixed(1)}% of the listed balance"><i style="width:${((b.share / maxShare) * 100).toFixed(1)}%"></i></div><span class="val num">${b.holders} · ${(b.share * 100).toFixed(1)}%</span></div>`,
          )
          .join("")
      : `<div class="empty">${icon.info}<span>No positive balances yet.</span></div>`;
    const top = hs.ranked.slice(0, 10);
    const maxTop = Math.max(0.0001, top[0]?.share ?? 0);
    this.el.querySelector("#top-holders")!.innerHTML = top
      .map(
        (x) =>
          `<div class="bar-row"><button class="linkish" data-addr="${esc(x.address)}">${esc(x.address.slice(0, 6))}</button><div class="bar"><i style="width:${((x.share / maxTop) * 100).toFixed(1)}%"></i></div><span class="val num">${compact(x.units)} ${esc(d.base.symbol)}</span></div>`,
      )
      .join("");
    const zero = d.holders.length - hs.ranked.length;
    this.el.querySelector("#holders-note")!.textContent =
      `${d.holdersNote}.${zero > 0 ? ` ${zero} of them held none at that block (bots and contracts usually end flat).` : ""} Buckets are by order of magnitude of ${d.base.symbol}.`;

    // Top traders.
    const tt = traders(d, 12);
    this.el.querySelector("#traders")!.innerHTML = `<thead><tr>
        <th><span class="th">${icon.trophy}#</span></th><th><span class="th">${icon.users}Trader</span></th>
        <th class="r"><span class="th">${icon.swaps}Swaps</span></th><th class="r"><span class="th">${icon.buy}Buys / sells</span></th>
        <th class="r"><span class="th">${icon.volume}Volume (${esc(q)})</span></th><th class="r"><span class="th">${icon.token}Net ${esc(d.base.symbol)}</span></th></tr></thead>
      <tbody>${tt
        .map(
          (
            t,
            i,
          ) => `<tr><td class="num">${i + 1}</td><td><button class="linkish" data-addr="${esc(t.address)}">${esc(short(t.address))}</button></td>
          <td class="r num">${t.trades}</td><td class="r num"><span class="up">${t.buys}</span> / <span class="down">${t.sells}</span></td>
          <td class="r num">${compact(t.volume)}</td><td class="r num ${t.netBase >= 0 ? "up" : "down"}">${t.netBase >= 0 ? "+" : "−"}${compact(Math.abs(t.netBase))}</td></tr>`,
        )
        .join("")}</tbody>`;
  }

  /** Address drawer: KPIs and every swap of that address in the data, newest first. */
  private showAddress(address: string) {
    const d = this.data!;
    const a = address.toLowerCase();
    const mine = d.swaps.filter((s) => s.trader === a || s.sender === a || s.recipient === a);
    const stats = topTraders(
      mine.filter((s) => s.trader === a),
      1,
    )[0];
    const routed = d.swaps.filter((s) => s.sender === a && s.trader !== a);
    const body = h("div");
    const explorer = d.chain.explorer;
    const kind = a === d.pool.address ? "Pool contract" : routed.length > 0 && !stats ? "Router / contract" : "Trader";
    body.innerHTML = `
      <div class="kpis">
        ${stat(icon.users, "Role", kind)}
        ${stat(icon.swaps, "Swaps", (stats?.trades ?? routed.length).toLocaleString("en-US"))}
        ${stat(icon.volume, `Volume (${d.quote.symbol})`, compact(stats?.volume ?? routed.reduce((x, s) => x + s.quote_volume, 0)))}
        ${stat(icon.token, `Net ${d.base.symbol}`, stats ? `<span class="${stats.netBase >= 0 ? "up" : "down"}">${stats.netBase >= 0 ? "+" : "−"}${compact(Math.abs(stats.netBase))}</span>` : "—")}
      </div>
      ${explorer ? `<p><a href="${esc(explorer)}/address/${esc(a)}" target="_blank" rel="noopener">${icon.external} Open in ${esc(new URL(explorer).host)}</a></p>` : ""}
      <ul class="feed">${mine
        .slice(-60)
        .reverse()
        .map(
          (
            s,
          ) => `<li><span class="side ${s.base_amount > 0 ? "buy" : "sell"}">${s.base_amount > 0 ? icon.buy : icon.sell}</span>
            <div class="main"><div class="l1"><b class="num">${compact(Math.abs(s.base_amount))} ${esc(d.base.symbol)}</b><span class="muted num">@ ${price(s.price)}</span></div>
            <div class="l2"><span>block ${s.block_number.toLocaleString("en-US")}</span><span>${s.trader === a ? "as trader" : "routed"}</span></div></div>
            <div class="right num">${compact(s.quote_volume)} ${esc(d.quote.symbol)}</div></li>`,
        )
        .join("")}</ul>`;
    openModal(a, icon.users, body);
  }
}

function stat(ico: string, k: string, v: string) {
  return `<div class="stat"><span class="chip-ico">${ico}</span><div style="min-width:0"><div class="k">${esc(k)}</div><div class="v num">${v}</div></div></div>`;
}

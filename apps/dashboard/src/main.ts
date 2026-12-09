/// <reference types="vite/client" />
import "./styles.css";
import { LiveSource } from "./data/live.js";
import type { TokenData } from "./data/model.js";
import { loadSnapshot } from "./data/snapshot.js";
import { validateTrace, type Trace } from "./data/trace.js";
import { icon } from "./icons.js";
import { esc, h, toast } from "./ui.js";
import { ReorgView, type ApiReorg } from "./views/reorg.js";
import { TokenView } from "./views/token.js";

type View = "token" | "reorg";
type Source = "snapshot" | "live";

const params = new URLSearchParams(location.search);
// docker compose builds the dashboard with VITE_DEFAULT_SOURCE=live and VITE_API_URL pointing at its API.
const apiBase = params.get("api") ?? import.meta.env.VITE_API_URL ?? "http://localhost:8787";
const defaultSource = import.meta.env.VITE_DEFAULT_SOURCE === "live" ? "live" : "snapshot";
const main = document.getElementById("main")!;

const state = {
  view: (location.hash === "#reorg" ? "reorg" : "token") as View,
  source: ((params.get("source") ?? defaultSource) === "live" ? "live" : "snapshot") as Source,
};

let token: TokenView | undefined;
let reorg: ReorgView | undefined;
let poll: ReturnType<typeof setInterval> | undefined;
let generation = "";
let trace: Trace | undefined;

// Static chrome.
document.getElementById("logo")!.innerHTML = icon.logo;
document.getElementById("repo")!.innerHTML = icon.github;
const tabs = [...document.querySelectorAll<HTMLButtonElement>(".tab")];
tabs[0]!.innerHTML = `${icon.token}<span>Token</span>`;
tabs[1]!.innerHTML = `${icon.fork}<span>Reorg visualiser</span>`;
const sourceSeg = document.getElementById("source")!;
for (const [k, label, ico] of [
  ["snapshot", "Base snapshot", icon.database],
  ["live", "Local anvil", icon.live],
] as const) {
  const b = h("button", "", `${ico}<span>${label}</span>`);
  b.type = "button";
  b.dataset.source = k;
  b.title =
    k === "snapshot" ? "Pre-indexed public Base pool (static JSON)" : `Running API at ${apiBase} (docker compose up)`;
  b.addEventListener("click", () => setSource(k));
  sourceSeg.append(b);
}
const themeBtn = document.getElementById("theme")!;
const drawTheme = () => {
  const dark = document.documentElement.dataset.theme !== "light";
  themeBtn.innerHTML = dark ? icon.sun : icon.moon;
  themeBtn.setAttribute("aria-label", dark ? "Switch to light theme" : "Switch to dark theme");
};
themeBtn.addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem("ci-theme", next);
  } catch {
    /* private mode */
  }
  drawTheme();
  dispatchEvent(new Event("themechange"));
});
drawTheme();

tabs.forEach((t) =>
  t.addEventListener("click", () => {
    history.replaceState(null, "", `${location.pathname}${location.search}#${t.dataset.view}`);
    setView(t.dataset.view as View);
  }),
);
addEventListener("hashchange", () => setView(location.hash === "#reorg" ? "reorg" : "token"));

function chrome() {
  tabs.forEach((t) => {
    const on = t.dataset.view === state.view;
    t.setAttribute("aria-selected", String(on));
    t.tabIndex = on ? 0 : -1;
  });
  sourceSeg
    .querySelectorAll<HTMLButtonElement>("button")
    .forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.source === state.source)));
}

function loading(text: string) {
  main.replaceChildren(h("div", "loading", `<div class="spinner" aria-hidden="true"></div><span>${esc(text)}</span>`));
}

function liveHelp(err: unknown) {
  const box = h("div", "grid");
  box.innerHTML = `<section class="panel span-12" aria-label="Local demo not reachable">
      <div class="empty">${icon.alert}<div>
        <strong style="color:var(--text)">No API at ${esc(apiBase)}</strong>
        <p style="margin:6px 0">The local mode reads a running indexer. Start anvil, the seeded scenario, the indexer and the API with:</p>
        <p style="margin:6px 0"><code>docker compose up</code></p>
        <p style="margin:6px 0">Then reload this page. Another address: add <code>?source=live&amp;api=http://host:port</code>.</p>
        <p class="muted" style="margin:6px 0 0;font-size:12px">${esc(err instanceof Error ? err.message : String(err))}</p>
      </div></div></section>`;
  main.replaceChildren(box);
}

async function tokenData(): Promise<TokenData> {
  return state.source === "live" ? new LiveSource(apiBase).load() : loadSnapshot("./data/snapshot.json");
}

async function showToken() {
  loading(state.source === "live" ? `Reading ${apiBase} …` : "Loading the Base snapshot …");
  try {
    const d = await tokenData();
    if (state.view !== "token") return;
    token?.destroy();
    token = new TokenView();
    main.replaceChildren(token.el);
    token.render(d);
    generation = d.generation;
  } catch (e) {
    if (state.source === "live") liveHelp(e);
    else toast(`Could not load the snapshot: ${e instanceof Error ? e.message : e}`, "warn");
  }
}

async function apiReorgs(): Promise<ApiReorg[] | null> {
  if (state.source !== "live") return null;
  try {
    const r = await fetch(`${apiBase}/api/v1/reorgs?limit=20`);
    if (!r.ok) return null;
    const j = (await r.json()) as ApiReorg[] | { items: ApiReorg[] };
    return Array.isArray(j) ? j : j.items;
  } catch {
    return null;
  }
}

async function showReorg() {
  loading("Loading the recorded reorg run …");
  try {
    trace ??= validateTrace(await (await fetch("./data/reorg-trace.json")).json());
    if (state.view !== "reorg") return;
    reorg?.destroy();
    reorg = new ReorgView();
    main.replaceChildren(reorg.el);
    reorg.render(trace);
    reorg.setApiReorgs(await apiReorgs());
  } catch (e) {
    toast(`Could not load the reorg trace: ${e instanceof Error ? e.message : e}`, "warn");
  }
}

function render() {
  chrome();
  token?.destroy();
  reorg?.destroy();
  token = reorg = undefined;
  void (state.view === "token" ? showToken() : showReorg());
  clearInterval(poll);
  if (state.source === "live") poll = setInterval(tick, 3000);
}

/** Live mode: refresh when the indexer's generation (cursor + last reorg) changes. */
async function tick() {
  try {
    const g = await new LiveSource(apiBase).generation();
    if (g === generation) return;
    if (state.view === "token" && token) {
      const d = await tokenData();
      generation = d.generation;
      token.render(d);
    } else if (state.view === "reorg" && reorg) {
      generation = g;
      reorg.setApiReorgs(await apiReorgs());
    }
  } catch {
    /* the API went away; the next tick tries again */
  }
}

function setView(v: View) {
  if (v === state.view) return;
  state.view = v;
  render();
}

function setSource(s: Source) {
  if (s === state.source) return;
  state.source = s;
  generation = "";
  const u = new URL(location.href);
  if (s === defaultSource) u.searchParams.delete("source");
  else u.searchParams.set("source", s);
  history.replaceState(null, "", u);
  render();
}

render();

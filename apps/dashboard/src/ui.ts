import { icon } from "./icons.js";

/** Escapes text for safe interpolation into HTML templates. */
export function esc(s: unknown): string {
  return String(s).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
}

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", html = ""): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html) e.innerHTML = html;
  return e;
}

export function panelHead(title: string, ico: string, extra = "", violet = false): string {
  return `<div class="panel-head"><h2><span class="chip-ico${violet ? " violet" : ""}">${ico}</span>${esc(title)}</h2><span class="spacer"></span>${extra}</div>`;
}

export function toast(msg: string, kind: "info" | "warn" = "info") {
  const host = document.getElementById("toasts");
  if (!host) return;
  const t = h("div", "toast", `${kind === "warn" ? icon.alert : icon.info}<span>${esc(msg)}</span>`);
  host.append(t);
  setTimeout(() => t.remove(), 4200);
}

/** Accessible modal: focus moves in, Tab is trapped, Esc / backdrop / close button dismiss, focus returns. */
export function openModal(title: string, titleIcon: string, body: HTMLElement): () => void {
  const prev = document.activeElement as HTMLElement | null;
  const back = h("div", "backdrop");
  const modal = h("div", "modal");
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-label", title);
  const head = h(
    "header",
    "",
    `<h3>${titleIcon}<span class="addr">${esc(title)}</span></h3><span style="flex:1"></span>`,
  );
  const close = h("button", "icon-btn", icon.close);
  close.type = "button";
  close.setAttribute("aria-label", "Close");
  head.append(close);
  const wrap = h("div", "body");
  wrap.append(body);
  modal.append(head, wrap);
  back.append(modal);
  document.body.append(back);
  const done = () => {
    back.remove();
    document.removeEventListener("keydown", onKey);
    prev?.focus();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") done();
    if (e.key === "Tab") {
      const f = [...modal.querySelectorAll<HTMLElement>("button, a[href], [tabindex]:not([tabindex='-1'])")];
      if (f.length === 0) return;
      const first = f[0]!;
      const last = f[f.length - 1]!;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };
  back.addEventListener("click", (e) => {
    if (e.target === back) done();
  });
  close.addEventListener("click", done);
  document.addEventListener("keydown", onKey);
  close.focus();
  return done;
}

/** Reads a CSS custom property of the current theme. */
export const cssVar = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** Sizes a canvas to its box at device pixel ratio and returns a 2D context in CSS pixels. */
export function fitCanvas(c: HTMLCanvasElement): { ctx: CanvasRenderingContext2D; w: number; h: number } {
  const r = c.getBoundingClientRect();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(1, Math.round(r.width));
  const hh = Math.max(1, Math.round(r.height));
  if (c.width !== w * dpr || c.height !== hh * dpr) {
    c.width = w * dpr;
    c.height = hh * dpr;
  }
  const ctx = c.getContext("2d")!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h: hh };
}

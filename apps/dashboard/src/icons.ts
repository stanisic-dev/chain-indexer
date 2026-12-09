/** Inline SVG icons (24×24, stroke = currentColor). Kept as strings so views can drop them into templates. */
const svg = (body: string, cls = "") =>
  `<svg class="ico ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const icon = {
  logo: `<svg class="logo" viewBox="0 0 32 32" aria-hidden="true"><defs><linearGradient id="lg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2dd4bf"/><stop offset="1" stop-color="#8b5cf6"/></linearGradient></defs><rect x="3" y="9" width="10" height="14" rx="3" fill="none" stroke="url(#lg)" stroke-width="2.4"/><rect x="19" y="9" width="10" height="14" rx="3" fill="none" stroke="url(#lg)" stroke-width="2.4"/><path d="M13 16h6" stroke="url(#lg)" stroke-width="2.4" stroke-linecap="round"/><circle class="logo-dot" cx="16" cy="16" r="1.8" fill="#2dd4bf"/></svg>`,
  token: svg(
    '<circle cx="12" cy="12" r="8"/><path d="M9.5 9.5h4a2 2 0 0 1 0 4h-3a2 2 0 0 0 0 4h4"/><path d="M12 7.5v1.5M12 17v1.5"/>',
  ),
  fork: svg(
    '<circle cx="6" cy="5" r="2"/><circle cx="18" cy="5" r="2"/><circle cx="12" cy="19" r="2"/><path d="M6 7v2a4 4 0 0 0 4 4h4a4 4 0 0 0 4-4V7M12 13v4"/>',
  ),
  sun: svg(
    '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  ),
  moon: svg('<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>'),
  database: svg(
    '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v6c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 11v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>',
  ),
  server: svg(
    '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>',
  ),
  price: svg('<path d="M3 17l5-5 4 4 8-9"/><path d="M15 7h5v5"/>'),
  change: svg('<path d="M7 17L17 7M9 7h8v8"/>'),
  volume: svg('<path d="M5 20V10M10 20V4M15 20v-7M20 20v-4"/>'),
  swaps: svg('<path d="M7 4L3 8l4 4M3 8h14M17 20l4-4-4-4M21 16H7"/>'),
  users: svg(
    '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><circle cx="17" cy="9" r="2.5"/><path d="M16 14.2a5 5 0 0 1 5.5 5"/>',
  ),
  blocks: svg(
    '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  ),
  candles: svg(
    '<path d="M7 3v4M7 17v4M17 5v3M17 16v3"/><rect x="5" y="7" width="4" height="10" rx="1"/><rect x="15" y="8" width="4" height="8" rx="1"/>',
  ),
  whale: svg(
    '<path d="M3 13c0 4 4 6 9 6 4.5 0 8-2.5 8-6V9l2-3h-3l-1 2"/><path d="M3 13c3 0 5-1 7-3M14 14h.01"/><path d="M6 6c0-1.5 1-2.5 2.5-2.5M9 7c0-1 .5-1.5 1.5-1.5"/>',
  ),
  bubbles: svg(
    '<circle cx="8" cy="9" r="4.5"/><circle cx="17" cy="7" r="3"/><circle cx="16" cy="17" r="4"/><path d="M11.5 11.5l1.6 2.3M12.4 8.4l1.8-.7"/>',
  ),
  holders: svg('<path d="M4 19h16M6 19V11M10 19V7M14 19v-5M18 19V9"/>'),
  trophy: svg(
    '<path d="M8 4h8v5a4 4 0 0 1-8 0V4zM8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8.5 20h7M10 17h4"/>',
  ),
  buy: svg('<path d="M12 19V5M6 11l6-6 6 6"/>', "buy"),
  sell: svg('<path d="M12 5v14M6 13l6 6 6-6"/>', "sell"),
  external: svg('<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>'),
  close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
  play: svg('<path d="M7 5l12 7-12 7z"/>'),
  pause: svg('<path d="M8 5v14M16 5v14"/>'),
  next: svg('<path d="M6 5l9 7-9 7zM18 5v14"/>'),
  prev: svg('<path d="M18 5l-9 7 9 7zM6 5v14"/>'),
  restart: svg('<path d="M4 4v6h6"/><path d="M4.5 15a8 8 0 1 0 1.9-8.3L4 10"/>'),
  check: svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>', "ok"),
  alert: svg('<path d="M12 3l9.5 17h-19z"/><path d="M12 10v4M12 17h.01"/>', "warn"),
  rollback: svg('<path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>'),
  search: svg('<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>'),
  info: svg('<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>'),
  github: `<svg class="ico" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>`,
  live: svg('<circle cx="12" cy="12" r="3"/><path d="M6.3 6.3a8 8 0 0 0 0 11.4M17.7 6.3a8 8 0 0 1 0 11.4"/>', "pulse"),
} as const;

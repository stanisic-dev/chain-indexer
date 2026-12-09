export interface LayoutNode {
  id: string;
  r: number;
  x: number;
  y: number;
}

/**
 * Deterministic force layout for the bubble map: links pull, bubbles repel and never overlap, everything stays in
 * the box. Runs a fixed number of iterations so the same data always draws the same picture.
 */
export function layoutBubbles(
  nodes: readonly { id: string; r: number }[],
  links: readonly { a: string; b: string; weight: number }[],
  width: number,
  height: number,
  iterations = 260,
  fill = 0.28,
): LayoutNode[] {
  const cx = width / 2;
  const cy = height / 2;
  const golden = Math.PI * (3 - Math.sqrt(5));
  // Scale all radii together so the bubbles cover about `fill` of the box, whatever its size.
  const area = nodes.reduce((s, n) => s + Math.PI * n.r * n.r, 0);
  const scale = area > 0 ? Math.min(2.5, Math.max(0.5, Math.sqrt((fill * width * height) / area))) : 1;
  const out: LayoutNode[] = nodes.map((n, i) => {
    const rad = Math.sqrt((i + 0.5) / Math.max(1, nodes.length)) * 0.42;
    return {
      id: n.id,
      r: n.r * scale,
      x: cx + Math.cos(i * golden) * rad * width,
      y: cy + Math.sin(i * golden) * rad * height,
    };
  });
  // Gravity follows the box's aspect ratio, so a wide box gets a wide cloud instead of a circle in the middle.
  const gx = 0.012 * Math.min(1, (height / width) ** 2);
  const gy = 0.012 * Math.min(1, (width / height) ** 2);
  const idx = new Map(out.map((n, i) => [n.id, i]));
  const maxW = Math.max(1, ...links.map((l) => l.weight));
  const pad = 4;
  for (let it = 0; it < iterations; it++) {
    const cool = 1 - it / iterations;
    // Springs along links.
    for (const l of links) {
      const a = out[idx.get(l.a) ?? -1];
      const b = out[idx.get(l.b) ?? -1];
      if (!a || !b) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.hypot(dx, dy) || 1;
      const rest = a.r + b.r + 26;
      const k = 0.02 * (0.3 + 0.7 * Math.sqrt(l.weight / maxW)) * cool;
      const f = (d - rest) * k;
      a.x += (dx / d) * f;
      a.y += (dy / d) * f;
      b.x -= (dx / d) * f;
      b.y -= (dy / d) * f;
    }
    // Gentle pull to the centre.
    for (const n of out) {
      n.x += (cx - n.x) * gx * cool;
      n.y += (cy - n.y) * gy * cool;
    }
    // Collisions (always resolved fully, also once cooled).
    for (let i = 0; i < out.length; i++) {
      for (let j = i + 1; j < out.length; j++) {
        const a = out[i]!;
        const b = out[j]!;
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let d = Math.hypot(dx, dy);
        if (d === 0) {
          dx = 1;
          dy = 0;
          d = 1;
        }
        const min = a.r + b.r + pad;
        if (d < min) {
          const push = (min - d) / 2;
          a.x -= (dx / d) * push;
          a.y -= (dy / d) * push;
          b.x += (dx / d) * push;
          b.y += (dy / d) * push;
        }
      }
    }
    for (const n of out) {
      n.x = Math.min(width - n.r - 2, Math.max(n.r + 2, n.x));
      n.y = Math.min(height - n.r - 2, Math.max(n.r + 2, n.y));
    }
  }
  return out;
}

/** Bubble radius from a value, square-root scaled between `min` and `max` pixels. */
export function radius(value: number, maxValue: number, min: number, max: number): number {
  if (maxValue <= 0) return min;
  return min + (max - min) * Math.sqrt(Math.max(0, value) / maxValue);
}

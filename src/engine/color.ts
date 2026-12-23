import type { ExtractedFrame } from './types';

export type Rgb = [number, number, number];

export function hexToRgb(hex: string): Rgb {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? [...clean].map((c) => c + c).join('') : clean;
  const n = parseInt(full, 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const part = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v)))
      .toString(16)
      .padStart(2, '0');
  return '#' + part(r) + part(g) + part(b);
}

export const luminance = ([r, g, b]: Rgb) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** Weighted RGB distance that tracks perceived difference (redmean). Roughly 9x plain mean squared error. */
export function colorDistance(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number) {
  const mean = (r1 + r2) / 2,
    dr = r1 - r2,
    dg = g1 - g2,
    db = b1 - b2;
  return (2 + mean / 256) * dr * dr + 4 * dg * dg + (2 + (255 - mean) / 256) * db * db;
}

/**
 * Learns up to `size` colours for one scene. Works on a 32³ histogram of every
 * sampled pixel, so the result is deterministic and independent of frame order.
 *
 * Pixels on strong edges count for less. They are blends of their neighbours,
 * and giving a blend its own colour draws a thin sliver around every outline.
 * Colours that barely lower the error are merged for the same reason.
 */
export function learnPalette(
  frames: Uint8Array[],
  width: number,
  size: number,
  masks?: Uint8Array[],
): Float32Array {
  const total = frames.reduce((n, f) => n + f.length / 3, 0);
  const stride = Math.max(1, Math.floor(total / 600_000));
  const bins = new Float64Array(32768 * 4);
  for (const [i, rgb] of frames.entries()) {
    const mask = masks?.[i];
    const count = rgb.length / 3;
    for (let p = (i * 7919) % stride; p < count; p += stride) {
      if (mask && !mask[p]) continue;
      const o = 3 * p;
      const right = (p + 1) % width ? o + 3 : o;
      const down = p + width < count ? o + 3 * width : o;
      let gradient = 0;
      for (let c = 0; c < 3; c++)
        gradient = Math.max(
          gradient,
          Math.abs(rgb[o + c] - rgb[right + c]),
          Math.abs(rgb[o + c] - rgb[down + c]),
        );
      const w = 1 / (1 + (gradient / 20) ** 2);
      const bin = 4 * (((rgb[o] >> 3) << 10) | ((rgb[o + 1] >> 3) << 5) | (rgb[o + 2] >> 3));
      bins[bin] += rgb[o] * w;
      bins[bin + 1] += rgb[o + 1] * w;
      bins[bin + 2] += rgb[o + 2] * w;
      bins[bin + 3] += w;
    }
  }
  const points: number[] = [],
    weights: number[] = [];
  let mass = 0;
  for (let b = 0; b < bins.length; b += 4) {
    const w = bins[b + 3];
    if (w <= 0) continue;
    points.push(bins[b] / w, bins[b + 1] / w, bins[b + 2] / w);
    weights.push(w);
    mass += w;
  }
  const n = weights.length;
  if (!n) return new Float32Array(3);

  // Weighted farthest-point seeding: large areas and distinct accents both earn
  // a seed, single stray pixels do not.
  const near = new Float64Array(n).fill(Infinity);
  const centers: number[][] = [];
  const counts: number[] = [];
  let next = 0;
  for (let i = 1; i < n; i++) if (weights[i] > weights[next]) next = i;
  while (centers.length < Math.min(size, n)) {
    const c = [points[3 * next], points[3 * next + 1], points[3 * next + 2]];
    centers.push(c);
    let best = 0;
    for (let i = 0; i < n; i++) {
      near[i] = Math.min(
        near[i],
        colorDistance(points[3 * i], points[3 * i + 1], points[3 * i + 2], c[0], c[1], c[2]),
      );
      const v = near[i] * weights[i] ** 0.5;
      if (v > best) {
        best = v;
        next = i;
      }
    }
    if (!best) break;
  }
  const lloyd = (iterations: number) => {
    for (let pass = 0; pass < iterations; pass++) {
      const sums = centers.map(() => [0, 0, 0, 0]);
      for (let i = 0; i < n; i++) {
        const r = points[3 * i],
          g = points[3 * i + 1],
          b = points[3 * i + 2];
        let k = 0,
          best = Infinity;
        for (let c = 0; c < centers.length; c++) {
          const d = colorDistance(r, g, b, centers[c][0], centers[c][1], centers[c][2]);
          if (d < best) {
            best = d;
            k = c;
          }
        }
        const s = sums[k],
          w = weights[i];
        s[0] += r * w;
        s[1] += g * w;
        s[2] += b * w;
        s[3] += w;
      }
      let shift = 0;
      sums.forEach((s, c) => {
        counts[c] = s[3];
        if (!s[3]) return;
        for (let k = 0; k < 3; k++) {
          const v = s[k] / s[3];
          shift = Math.max(shift, Math.abs(v - centers[c][k]));
          centers[c][k] = v;
        }
      });
      if (shift < 0.3) break;
    }
  };
  lloyd(24);
  for (;;) {
    let cost = 1.5,
      drop = -1,
      into = 0;
    for (let a = 0; a < centers.length && centers.length > 2; a++)
      for (let b = 0; b < a; b++) {
        const w = (counts[a] * counts[b]) / Math.max(1e-9, counts[a] + counts[b]) / mass;
        const [p, q] = [centers[a], centers[b]];
        const v = w * colorDistance(p[0], p[1], p[2], q[0], q[1], q[2]);
        if (v < cost) {
          cost = v;
          drop = a;
          into = b;
        }
      }
    if (drop < 0) break;
    const w = counts[drop] + counts[into];
    if (w)
      for (let k = 0; k < 3; k++)
        centers[into][k] = (centers[into][k] * counts[into] + centers[drop][k] * counts[drop]) / w;
    counts[into] = w;
    centers.splice(drop, 1);
    counts.splice(drop, 1);
  }
  lloyd(6);
  return Float32Array.from(centers.flat());
}

/** Nearest palette entry through a lazily filled 18-bit table. */
export function paletteLookup(palette: Float32Array) {
  const table = new Uint8Array(1 << 18).fill(255);
  return (r: number, g: number, b: number) => {
    const key = ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2);
    if (table[key] !== 255) return table[key];
    let k = 0,
      best = Infinity;
    for (let o = 0; o < palette.length; o += 3) {
      const d = colorDistance(r, g, b, palette[o], palette[o + 1], palette[o + 2]);
      if (d < best) {
        best = d;
        k = o / 3;
      }
    }
    return (table[key] = k);
  };
}

/**
 * Splits a clip at hard cuts. Compares thumbnails with a one-cell search so
 * motion scores low, and asks for a histogram shift before calling a moderate
 * change a cut. Returns the first frame of every scene.
 */
export function detectScenes(frames: ExtractedFrame[]): number[] {
  const W = 40,
    H = 24,
    starts = [0];
  let before: Float32Array | undefined;
  for (const [f, { imageData }] of frames.entries()) {
    const { width, height, data } = imageData;
    const now = new Float32Array(W * H * 3);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const x0 = Math.floor((x * width) / W),
          x1 = Math.max(x0 + 1, Math.floor(((x + 1) * width) / W));
        const y0 = Math.floor((y * height) / H),
          y1 = Math.max(y0 + 1, Math.floor(((y + 1) * height) / H));
        const o = 3 * (y * W + x);
        let n = 0;
        for (let j = y0; j < y1 && j < height; j++)
          for (let i = x0; i < x1 && i < width; i++) {
            const p = 4 * (j * width + i);
            now[o] += data[p];
            now[o + 1] += data[p + 1];
            now[o + 2] += data[p + 2];
            n++;
          }
        for (let c = 0; c < 3; c++) now[o + c] /= n || 1;
      }
    if (before) {
      const a = before;
      let residual = 0;
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
          const p = 3 * (y * W + x);
          let best = Infinity;
          for (let j = Math.max(0, y - 1); j <= Math.min(H - 1, y + 1); j++)
            for (let i = Math.max(0, x - 1); i <= Math.min(W - 1, x + 1); i++) {
              const q = 3 * (j * W + i);
              const d =
                Math.abs(a[q] - now[p]) + Math.abs(a[q + 1] - now[p + 1]) + Math.abs(a[q + 2] - now[p + 2]);
              if (d < best) best = d;
            }
          residual += best / 3;
        }
      residual /= W * H;
      const histogram = new Map<number, number>();
      const add = (t: Float32Array, v: number) => {
        for (let p = 0; p < t.length; p += 3) {
          const k = ((t[p] >> 4) << 8) | ((t[p + 1] >> 4) << 4) | (t[p + 2] >> 4);
          histogram.set(k, (histogram.get(k) ?? 0) + v);
        }
      };
      add(a, 1);
      add(now, -1);
      let shift = 0;
      for (const v of histogram.values()) shift += Math.abs(v);
      shift /= 2 * W * H;
      if (residual > 30 || (residual > 12 && shift > 0.35)) starts.push(f);
    }
    before = now;
  }
  return starts;
}

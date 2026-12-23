import type { Contour, Point } from './types';
import { connectedComponents } from './regions';

/** Pixels of padding, so shapes that touch the frame run off its edge instead of tracing it. */
const PAD = 2;
/** How far a hidden edge may stray. Later shapes overlap it by about two pixels. */
const HIDDEN = 1.5;

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** A dense closed boundary. `slack` is the distance each point allows a polygon edge to miss it by. */
export interface Loop {
  x: Float32Array;
  y: Float32Array;
  slack: Float32Array;
  area: number;
}

export interface LabelImage {
  width: number;
  height: number;
  labels: Uint8Array;
  maxBand: number;
}

/** Fraction of the way from pixel `p` (inside) to pixel `q` (outside) where the edge falls. */
export type EdgeLocator = (p: number, q: number, inside: number, outside: number) => number;

/** Places edges between pixels by how strongly each one blends the two region colours. */
export function colorEdges(
  source: ArrayLike<number>,
  channels: 3 | 4,
  palette: ArrayLike<number>,
): EdgeLocator {
  return (p, q, a, b) => {
    let len = 0,
      tp = 0,
      tq = 0;
    for (let c = 0; c < 3; c++) {
      const d = palette[3 * a + c] - palette[3 * b + c];
      len += d * d;
      tp += (source[channels * p + c] - palette[3 * b + c]) * d;
      tq += (source[channels * q + c] - palette[3 * b + c]) * d;
    }
    if (len < 100) return 0.5;
    return crossing(tp / len, tq / len, 0.5);
  };
}

/** Places edges where a continuous mask or brightness field crosses its cutoff. */
export function fieldEdges(field: ArrayLike<number>, cutoff: number): EdgeLocator {
  return (p, q) => crossing(field[p], field[q], cutoff);
}

function crossing(inside: number, outside: number, level: number) {
  const span = inside - outside;
  if (Math.abs(span) < 1e-3) return 0.5;
  const t = (inside - level) / span;
  return t > 0 && t < 1 ? Math.max(0.08, Math.min(0.92, t)) : 0.5;
}

/**
 * Turns a label map into closed boundaries, one set per colour.
 *
 * Colours are painted in index order, so a shape only has to be exact where it
 * meets an earlier colour. Wherever a later colour will cover it, the shape
 * extends underneath and its outline is free to take the simplest route. That
 * closes the cracks between neighbours, and each visible edge is stored once.
 */
export function traceRegions(
  image: LabelImage,
  locate: EdgeLocator,
  slack: (band: number) => number,
): Loop[][] {
  const { width, height, maxBand } = image;
  const w = width + 2 * PAD,
    h = height + 2 * PAD;
  const labels = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      labels[y * w + x] =
        image.labels[
          Math.max(0, Math.min(height - 1, y - PAD)) * width + Math.max(0, Math.min(width - 1, x - PAD))
        ];
  const { ids, bands: absorbed } = coverage(labels, w, maxBand);
  const mask = new Uint8Array(w * h);
  const tracer = createTracer(w, h);
  // Lowest colour in each 3x3 block. A later pixel touching an earlier colour
  // stays out of the shape, or it would peek past the edge of what covers it.
  const lowest = labels.slice();
  for (const [step, limit] of [
    [1, w],
    [w, 0],
  ]) {
    const row = lowest.slice();
    for (let p = 0; p < row.length; p++) {
      if (limit ? p % w : p >= w) lowest[p] = Math.min(lowest[p], row[p - step]);
      if (limit ? (p + 1) % w : p + w < row.length) lowest[p] = Math.min(lowest[p], row[p + step]);
    }
  }
  const boxes = Array.from({ length: maxBand + 1 }, () => ({ x0: w, y0: h, x1: -1, y1: -1 }));
  for (let y = 0, p = 0; y < h; y++)
    for (let x = 0; x < w; x++, p++) {
      const box = boxes[labels[p]];
      if (x < box.x0) box.x0 = x;
      if (x > box.x1) box.x1 = x;
      if (y < box.y0) box.y0 = y;
      if (y > box.y1) box.y1 = y;
    }
  const loops: Loop[][] = [[]];
  for (let band = 1; band <= maxBand; band++) {
    loops.push([]);
    const own = boxes[band];
    if (own.x1 < 0) continue;
    const take = absorbed[band];
    // Shapes grow past their own pixels by the two-pixel overlap and by
    // whatever they absorb, so widen the box to match.
    const box = { ...own };
    for (const c of take.regions) {
      box.x0 = Math.min(box.x0, c.x0);
      box.y0 = Math.min(box.y0, c.y0);
      box.x1 = Math.max(box.x1, c.x1);
      box.y1 = Math.max(box.y1, c.y1);
    }
    box.x0 = Math.max(0, box.x0 - 3);
    box.y0 = Math.max(0, box.y0 - 3);
    box.x1 = Math.min(w - 1, box.x1 + 3);
    box.y1 = Math.min(h - 1, box.y1 + 3);
    for (let y = box.y0; y <= box.y1; y++)
      for (let x = box.x0, p = y * w + x; x <= box.x1; x++, p++) {
        const l = labels[p];
        mask[p] = l === band || (l > band && lowest[p] >= band && take.under[ids[p]]) ? 1 : 0;
      }
    for (let step = 0; step < 2; step++) {
      const front: number[] = [];
      for (let y = box.y0; y <= box.y1; y++)
        for (let x = box.x0, p = y * w + x; x <= box.x1; x++, p++)
          if (
            !mask[p] &&
            labels[p] > band &&
            lowest[p] >= band &&
            ((x && mask[p - 1]) ||
              (x < w - 1 && mask[p + 1]) ||
              (y && mask[p - w]) ||
              (y < h - 1 && mask[p + w]))
          )
            front.push(p);
      for (const p of front) mask[p] = 1;
    }
    const visible = slack(band);
    loops[band] = tracer(
      mask,
      (p, q) => {
        if (q < 0 || labels[q] > band || labels[p] !== band) return null;
        const px = (p % w) - PAD,
          py = Math.floor(p / w) - PAD,
          qx = (q % w) - PAD,
          qy = Math.floor(q / w) - PAD;
        if (Math.min(px, py, qx, qy) < 0 || Math.max(px, qx) >= width || Math.max(py, qy) >= height)
          return null;
        return { at: locate(py * width + px, qy * width + qx, band, labels[q]), slack: visible };
      },
      box,
    );
    for (let y = box.y0; y <= box.y1; y++) mask.fill(0, y * w + box.x0, y * w + box.x1 + 1);
  }
  return loops;
}

/**
 * Decides which later regions a shape should run beneath. One largely enclosed
 * by the shape is cheaper to paint over than to cut around.
 */
function coverage(labels: Uint8Array, w: number, maxBand: number) {
  const { ids, count } = connectedComponents(labels, w);
  const label = new Uint8Array(count);
  const boxes: Box[] = Array.from({ length: count }, () => ({ x0: w, y0: Infinity, x1: -1, y1: -1 }));
  const links: Map<number, number>[] = Array.from({ length: count }, () => new Map());
  const touch = (a: number, b: number) => {
    links[a].set(b, (links[a].get(b) ?? 0) + 1);
    links[b].set(a, (links[b].get(a) ?? 0) + 1);
  };
  for (let p = 0; p < ids.length; p++) {
    label[ids[p]] = labels[p];
    const box = boxes[ids[p]],
      x = p % w,
      y = (p - x) / w;
    if (x < box.x0) box.x0 = x;
    if (x > box.x1) box.x1 = x;
    if (y < box.y0) box.y0 = y;
    if (y > box.y1) box.y1 = y;
    if ((p + 1) % w && ids[p + 1] !== ids[p]) touch(ids[p], ids[p + 1]);
    if (p + w < ids.length && ids[p + w] !== ids[p]) touch(ids[p], ids[p + w]);
  }
  const bands: { under: Uint8Array; regions: Box[] }[] = [];
  const order = Array.from({ length: count }, (_, i) => i).sort((a, b) => label[b] - label[a]);
  // Walk down the bands, growing groups of touching later regions as we go.
  const root = Int32Array.from({ length: count }, (_, i) => i);
  const find = (i: number) => {
    while (root[i] !== i) i = root[i] = root[root[i]];
    return i;
  };
  let next = 0;
  for (let band = maxBand; band > 0; band--) {
    const own = new Float64Array(count),
      all = new Float64Array(count);
    for (let k = 0; k < next; k++) {
      const c = order[k],
        r = find(c);
      for (const [other, edge] of links[c]) {
        if (label[other] > band) continue;
        all[r] += edge;
        if (label[other] === band) own[r] += edge;
      }
    }
    const take = new Uint8Array(count);
    for (let k = 0; k < next; k++) {
      const r = find(order[k]);
      take[order[k]] = Number(own[r] > 0.4 * all[r]);
    }
    bands[band] = { under: take, regions: boxes.filter((_, c) => take[c]) };
    while (next < count && label[order[next]] === band) {
      const c = order[next++];
      for (const other of links[c].keys()) if (label[other] >= band) root[find(other)] = find(c);
    }
  }
  return { ids, bands };
}

// Directed cell edges, 0 = N, 1 = E, 2 = S, 3 = W, with the shape on the right.
// Index bits are (TL << 3) | (TR << 2) | (BR << 1) | BL. Outer loops get positive
// shoelace area and holes negative, so a nonzero fill needs no extra bookkeeping.
const CELLS: readonly (readonly number[])[] = [
  [],
  [3, 2],
  [2, 1],
  [3, 1],
  [1, 0],
  [3, 2, 1, 0],
  [2, 0],
  [3, 0],
  [0, 3],
  [0, 2],
  [0, 3, 2, 1],
  [0, 1],
  [1, 3],
  [1, 2],
  [2, 3],
  [],
];

/** Marching squares over a mask, calling `edge` to place each inside/outside crossing. */
function createTracer(w: number, h: number) {
  const stride = 2 * w + 3;
  const next = new Int32Array(stride * (2 * h + 3)).fill(-1);
  const hx = [0, 1, 0, -1],
    hy = [-1, 0, 1, 0];
  return (
    mask: Uint8Array,
    edge: (p: number, q: number) => { at: number; slack: number } | null,
    box: Box,
  ): Loop[] => {
    const starts: number[] = [];
    const at = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : mask[y * w + x]);
    for (let y = box.y0; y <= box.y1 + 1; y++) {
      let tl = at(box.x0 - 1, y - 1),
        bl = at(box.x0 - 1, y);
      for (let x = box.x0; x <= box.x1 + 1; x++) {
        const tr = at(x, y - 1),
          br = at(x, y);
        const cell = CELLS[(tl << 3) | (tr << 2) | (br << 1) | bl];
        tl = tr;
        bl = br;
        for (let s = 0; s < cell.length; s += 2) {
          const key = (e: number) => (2 * y + hy[e] + 1) * stride + 2 * x + hx[e] + 1;
          const from = key(cell[s]);
          next[from] = key(cell[s + 1]);
          starts.push(from);
        }
      }
    }
    const loops: Loop[] = [];
    for (const start of starts) {
      if (next[start] < 0) continue;
      const xs: number[] = [],
        ys: number[] = [],
        slack: number[] = [];
      for (let key = start; next[key] >= 0;) {
        const gx = (key % stride) - 1,
          gy = Math.floor(key / stride) - 1;
        // Odd gx crosses between vertical neighbours, odd gy between horizontal ones.
        const vertical = (gx & 1) !== 0;
        const ax = vertical ? (gx - 1) / 2 : gx / 2 - 1,
          ay = vertical ? gy / 2 - 1 : (gy - 1) / 2;
        const bx = vertical ? ax : ax + 1,
          by = vertical ? ay + 1 : ay;
        const inside = at(ax, ay) === 1;
        const index = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? -1 : y * w + x);
        const p = inside ? index(ax, ay) : index(bx, by),
          q = inside ? index(bx, by) : index(ax, ay);
        const found = edge(p, q);
        const t = found ? (inside ? found.at : 1 - found.at) : 0.5;
        xs.push(ax + 0.5 + (vertical ? 0 : t) - PAD);
        ys.push(ay + 0.5 + (vertical ? t : 0) - PAD);
        slack.push(found ? found.slack : HIDDEN);
        const following = next[key];
        next[key] = -1;
        key = following;
      }
      if (xs.length < 4) continue;
      const loop = {
        x: Float32Array.from(xs),
        y: Float32Array.from(ys),
        slack: Float32Array.from(slack),
        area: 0,
      };
      smooth(loop);
      loop.area = loopArea(loop);
      loops.push(loop);
    }
    return loops;
  };
}

/** One light pass that removes staircase jitter without moving real corners much. */
function smooth(loop: Loop) {
  const n = loop.x.length;
  if (n < 12) return;
  for (const v of [loop.x, loop.y]) {
    const old = v.slice();
    for (let i = 0; i < n; i++) v[i] = 0.25 * old[(i + n - 1) % n] + 0.5 * old[i] + 0.25 * old[(i + 1) % n];
  }
}

function loopArea({ x, y }: Loop) {
  let sum = 0;
  for (let i = 0, j = x.length - 1; i < x.length; j = i++) sum += x[j] * y[i] - x[i] * y[j];
  return sum / 2;
}

// ---------------------------------------------------------------------------
// Polygon fitting
// ---------------------------------------------------------------------------

export interface Knots {
  /** Positions of the vertices along the loop, in cyclic order. */
  at: number[];
  points: Point[];
  /** Index of the vertex each one continues in the previous frame, or -1. */
  from: number[];
}

/** Largest miss between loop points strictly inside (a, b) and a segment, in units of slack squared. */
function worst(loop: Loop, a: number, b: number, p: Point, q: Point): { miss: number; at: number } {
  const n = loop.x.length;
  const dx = q.x - p.x,
    dy = q.y - p.y,
    len = dx * dx + dy * dy;
  let miss = 0,
    at = -1;
  for (let i = (a + 1) % n; i !== b; i = i + 1 === n ? 0 : i + 1) {
    const ex = loop.x[i] - p.x,
      ey = loop.y[i] - p.y;
    const t = len > 1e-9 ? Math.max(0, Math.min(1, (ex * dx + ey * dy) / len)) : 0;
    const ux = ex - t * dx,
      uy = ey - t * dy;
    const d = (ux * ux + uy * uy) / loop.slack[i] ** 2;
    if (d > miss) {
      miss = d;
      at = i;
    }
  }
  return { miss, at };
}

const on = (loop: Loop, i: number): Point => ({ x: loop.x[i], y: loop.y[i] });

/** Adds vertices between two knots until every loop point is within its slack. */
function split(loop: Loop, a: number, b: number, out: number[]) {
  const { miss, at } = worst(loop, a, b, on(loop, a), on(loop, b));
  if (miss <= 1 || at < 0) return;
  split(loop, a, at, out);
  out.push(at);
  split(loop, at, b, out);
}

/** Removes the vertices that matter least while the outline stays within tolerance. */
function prune(loop: Loop, knots: Knots, limit: number) {
  const { at, points, from } = knots;
  const cost = (i: number) => {
    const n = at.length,
      a = (i + n - 1) % n,
      b = (i + 1) % n;
    return worst(loop, at[a], at[b], points[a], points[b]).miss;
  };
  const costs = at.map((_, i) => cost(i));
  while (at.length > 3) {
    let k = 0;
    for (let i = 1; i < costs.length; i++) if (costs[i] < costs[k]) k = i;
    if (costs[k] > limit) break;
    for (const list of [at, points, from, costs] as unknown[][]) list.splice(k, 1);
    const n = at.length;
    for (const i of [(k + n - 1) % n, k % n]) costs[i] = cost(i);
  }
}

/**
 * Moves vertices off the traced points and onto the intersection of lines
 * fitted to the edges either side, which averages out pixel noise.
 */
function sharpen(loop: Loop, knots: Knots) {
  const { at, points } = knots;
  const n = at.length,
    m = loop.x.length;
  const lines = at.map((a, k) => {
    const b = at[(k + 1) % n];
    let sw = 0,
      sx = 0,
      sy = 0;
    const count = (b - a + m) % m;
    if (count < 4) return null;
    for (let i = 0; i <= count; i++) {
      const j = (a + i) % m,
        w = loop.slack[j] ** -2 * (i && i < count ? 1 : 0.5);
      sw += w;
      sx += w * loop.x[j];
      sy += w * loop.y[j];
    }
    const cx = sx / sw,
      cy = sy / sw;
    let xx = 0,
      xy = 0,
      yy = 0;
    for (let i = 0; i <= count; i++) {
      const j = (a + i) % m,
        w = loop.slack[j] ** -2 * (i && i < count ? 1 : 0.5);
      const dx = loop.x[j] - cx,
        dy = loop.y[j] - cy;
      xx += w * dx * dx;
      xy += w * dx * dy;
      yy += w * dy * dy;
    }
    const angle = 0.5 * Math.atan2(2 * xy, xx - yy);
    return { cx, cy, dx: Math.cos(angle), dy: Math.sin(angle) };
  });
  return points.map((p, k) => {
    const a = lines[(k + n - 1) % n],
      b = lines[k];
    if (!a || !b) return p;
    const cross = a.dx * b.dy - a.dy * b.dx;
    if (Math.abs(cross) < 0.2) return p;
    const t = ((b.cx - a.cx) * b.dy - (b.cy - a.cy) * b.dx) / cross;
    const q = { x: a.cx + t * a.dx, y: a.cy + t * a.dy };
    return Math.hypot(q.x - p.x, q.y - p.y) < 1.6 * loop.slack[at[k]] ? q : p;
  });
}

/** Settles each vertex on the coordinate grid, preferring positions that are free to encode. */
function settle(loop: Loop, knots: Knots, grid: number, previous?: Point[]) {
  const { at, points, from } = knots;
  const ideal = sharpen(loop, knots);
  const n = at.length;
  const snap = (p: Point) => ({ x: Math.round(p.x * grid) / grid, y: Math.round(p.y * grid) / grid });
  let dx = 0,
    dy = 0;
  for (let k = 0; k < n; k++) {
    const a = (k + n - 1) % n,
      b = (k + 1) % n;
    const error = (p: Point) =>
      Math.max(
        worst(loop, at[a], at[k], points[a], p).miss,
        worst(loop, at[k], at[b], p, points[b]).miss,
        ((p.x - loop.x[at[k]]) ** 2 + (p.y - loop.y[at[k]]) ** 2) / (2 * loop.slack[at[k]] ** 2),
      );
    let choice = snap(ideal[k]);
    const old = from[k] >= 0 ? previous?.[from[k]] : undefined;
    if (old) {
      // Standing still, or moving with the neighbouring vertex, costs almost nothing.
      for (const p of [old, { x: old.x + dx, y: old.y + dy }])
        if (Math.hypot(p.x - choice.x, p.y - choice.y) < 1.5 * loop.slack[at[k]] && error(p) < 0.8) {
          choice = p;
          break;
        }
    }
    if (error(choice) > 1.6) {
      const plain = snap(on(loop, at[k]));
      if (error(plain) < error(choice)) choice = plain;
    }
    points[k] = choice;
    if (old) {
      dx = choice.x - old.x;
      dy = choice.y - old.y;
    }
  }
}

function tidy(knots: Knots): Knots | null {
  // Snapping can stack vertices. Drop repeats, keeping whichever has history.
  const { at, points, from } = knots;
  for (let i = 0; i < at.length && at.length > 2;) {
    const j = (i + 1) % at.length;
    if (points[i].x === points[j].x && points[i].y === points[j].y) {
      const k = from[j] >= 0 && from[i] < 0 ? i : j;
      for (const list of [at, points, from] as unknown[][]) list.splice(k, 1);
      if (k < i) i--;
    } else i++;
  }
  return at.length < 3 || Math.abs(signedPolygonArea(points)) < 0.5 ? null : knots;
}

/** Fits a fresh polygon to a loop. */
export function fitLoop(loop: Loop, grid = 1): Knots | null {
  const n = loop.x.length;
  const farthest = (from: number) => {
    let k = from,
      best = -1;
    for (let i = 0; i < n; i++) {
      const d = (loop.x[i] - loop.x[from]) ** 2 + (loop.y[i] - loop.y[from]) ** 2;
      if (d > best) {
        best = d;
        k = i;
      }
    }
    return k;
  };
  const a = farthest(0),
    b = farthest(a);
  if (a === b) return null;
  const at = [a];
  split(loop, a, b, at);
  at.push(b);
  split(loop, b, a, at);
  const knots = { at, points: at.map((i) => on(loop, i)), from: at.map(() => -1) };
  prune(loop, knots, 0.8);
  settle(loop, knots, grid);
  return tidy(knots);
}

/**
 * Carries a polygon from the previous frame onto a new loop. Each vertex slides
 * to the matching part of the outline, new ones appear only where the shape
 * outgrew the old polygon, and redundant ones go. Returns null if the shapes
 * are too different to be the same thing.
 */
export function carryPolygon(loop: Loop, previous: Point[], expected: Point[], grid = 1): Knots | null {
  const n = previous.length,
    full = loop.x.length;
  const stride = Math.max(1, Math.ceil(full / 2400), Math.ceil((n * full) / 3_000_000));
  const m = Math.floor(full / stride);
  if (m < 4) return null;
  const reach = Math.max(6, Math.min(40, Math.sqrt(Math.abs(loop.area)) * 0.35));
  const cap = reach * reach;
  const lx = new Float32Array(m),
    ly = new Float32Array(m),
    tx = new Float32Array(m),
    ty = new Float32Array(m);
  for (let j = 0; j < m; j++) {
    const i = j * stride;
    lx[j] = loop.x[i];
    ly[j] = loop.y[i];
    const a = (i + full - 3) % full,
      b = (i + 3) % full;
    const dx = loop.x[b] - loop.x[a],
      dy = loop.y[b] - loop.y[a],
      len = Math.hypot(dx, dy) || 1;
    tx[j] = dx / len;
    ty[j] = dy / len;
  }
  const cost = new Float32Array(n * m);
  let anchor = 0,
    slot = 0,
    low = Infinity;
  for (let i = 0; i < n; i++) {
    const p = expected[i],
      a = expected[(i + n - 1) % n],
      b = expected[(i + 1) % n];
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const ux = (b.x - a.x) / len,
      uy = (b.y - a.y) / len;
    for (let j = 0; j < m; j++) {
      const d = (p.x - lx[j]) ** 2 + (p.y - ly[j]) ** 2;
      const v = Math.min(cap, d) + 5 * (1 - ux * tx[j] - uy * ty[j]);
      cost[i * m + j] = v;
      if (v < low) {
        low = v;
        anchor = i;
        slot = j;
      }
    }
  }
  // Pin the most certain vertex, then find the cheapest assignment that keeps
  // the rest in order around the loop.
  const back = new Int32Array(n * m);
  let row = new Float64Array(m).fill(Infinity);
  row[0] = low;
  for (let k = 1; k < n; k++) {
    const i = (anchor + k) % n;
    const now = new Float64Array(m);
    let best = Infinity,
      from = 0;
    for (let j = 0; j < m; j++) {
      if (row[j] < best) {
        best = row[j];
        from = j;
      }
      now[j] = best + cost[i * m + ((slot + j) % m)];
      back[k * m + j] = from;
    }
    row = now;
  }
  let j = 0;
  for (let k = 1; k < m; k++) if (row[k] < row[j]) j = k;
  const place = new Int32Array(n);
  for (let k = n - 1; k >= 0; k--) {
    place[(anchor + k) % n] = (slot + j) % m;
    j = back[k * m + j];
  }
  let lost = 0;
  for (let i = 0; i < n; i++) if (cost[i * m + place[i]] >= cap) lost++;
  if (lost > n * 0.5) return null;

  // Where several vertices land together, the closest one survives.
  const owner = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const v = cost[i * m + place[i]];
    if (v >= cap) continue;
    const rival = owner.get(place[i]);
    if (rival === undefined || v < cost[rival * m + place[i]]) owner.set(place[i], i);
  }
  const kept = [...owner].sort((a, b) => a[1] - b[1]);
  if (kept.length < 2) return null;
  const knots: Knots = { at: [], points: [], from: [] };
  kept.forEach(([spot, vertex], k) => {
    const a = spot * stride,
      b = kept[(k + 1) % kept.length][0] * stride;
    const fresh = [a];
    split(loop, a, b, fresh);
    fresh.forEach((i, c) => {
      knots.at.push(i);
      knots.points.push(on(loop, i));
      knots.from.push(c ? -1 : vertex);
    });
  });
  prune(loop, knots, 0.8);
  // Start on a surviving vertex so the links always ascend.
  const first = knots.from.findIndex((v) => v >= 0);
  if (first < 0) return null;
  for (const list of [knots.at, knots.points, knots.from] as unknown[][]) list.push(...list.splice(0, first));
  settle(loop, knots, grid, previous);
  const done = tidy(knots);
  // One survivor cannot span a shape, so there would be nothing to draw in between.
  if (!done || done.from[0] < 0 || done.from.filter((v) => v >= 0).length < 2) return null;
  return done;
}

export function buildContour(points: Point[], colorIndex: number): Contour {
  const area = signedPolygonArea(points);
  const bbox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  let cx = 0,
    cy = 0;
  for (const { x, y } of points) {
    bbox.minX = Math.min(bbox.minX, x);
    bbox.minY = Math.min(bbox.minY, y);
    bbox.maxX = Math.max(bbox.maxX, x);
    bbox.maxY = Math.max(bbox.maxY, y);
    cx += x / points.length;
    cy += y / points.length;
  }
  return { trackId: -1, colorIndex, isHole: area < 0, area, bbox, centroid: { x: cx, y: cy }, points };
}

export function signedPolygonArea(points: Point[]): number {
  let sum = 0,
    a = points[points.length - 1];
  for (const b of points) {
    sum += a.x * b.y - b.x * a.y;
    a = b;
  }
  return sum / 2;
}

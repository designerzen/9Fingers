import type { Contour, PipelineSettings, Point } from './types';
import type { SegmentedFrame } from './segmentation';

// Edge enum: 0 = N, 1 = E, 2 = S, 3 = W
type EdgeId = 0 | 1 | 2 | 3;

/**
 * Directed Marching Squares lookup table (foreground kept on right side of directed edge).
 * Code bits: (TL << 3) | (TR << 2) | (BR << 1) | BL.
 * Outer contours wind with positive shoelace area; interior holes wind with negative area.
 */
const MS_TABLE: ReadonlyArray<ReadonlyArray<readonly [EdgeId, EdgeId]>> = [
  [], // 0: 0000
  [[3, 2]], // 1: BL -> W->S
  [[2, 1]], // 2: BR -> S->E
  [[3, 1]], // 3: BL+BR -> W->E
  [[1, 0]], // 4: TR -> E->N
  [
    [3, 2],
    [1, 0],
  ], // 5: TR+BL saddle
  [[2, 0]], // 6: TR+BR -> S->N
  [[3, 0]], // 7: ~TL -> W->N
  [[0, 3]], // 8: TL -> N->W
  [[0, 2]], // 9: TL+BL -> N->S
  [
    [0, 3],
    [2, 1],
  ], // 10: TL+BR saddle
  [[0, 1]], // 11: ~TR -> N->E
  [[1, 3]], // 12: TL+TR -> E->W
  [[1, 2]], // 13: ~BR -> E->S
  [[2, 3]], // 14: ~BL -> S->W
  [], // 15: 1111
];

/**
 * Extracts clean, simplified closed polygon contours (including interior holes)
 * for every active band in a segmented frame.
 */
export function vectorizeSegmentedFrame(
  seg: SegmentedFrame,
  settings: PipelineSettings,
  loopCache = new Map<number, Point[][]>(),
): Contour[] {
  const { width, height, labels, maxBand, stackedBands } = seg;
  const contours: Contour[] = [];

  for (let band = 1; band <= maxBand; band++) {
    const backdrop = settings.engine === 'layered' && band < 6;
    const minArea = settings.minArea * (backdrop ? 4 : 1);
    let rawLoops = loopCache.get(band);
    if (!rawLoops) {
      const include = new Uint8Array(maxBand + 1);
      for (let k = 1; k <= maxBand; k++)
        include[k] = seg.ancestors?.[k][band] ?? Number(stackedBands ? k >= band : k === band);
      const mask = new Uint8Array(width * height);
      let fgCount = 0;
      for (let i = 0; i < labels.length; i++) {
        const active = include[labels[i]];
        if (active) {
          mask[i] = 1;
          fgCount++;
        }
      }
      rawLoops = fgCount ? extractMarchingSquaresLoops(mask, width, height) : [];
      loopCache.set(band, rawLoops);
    }

    for (const loop of rawLoops) {
      const rawArea = signedPolygonArea(loop);
      const absArea = Math.abs(rawArea);
      if (absArea < minArea) continue;

      let pts = removeCollinearPoints(loop);
      for (let s = 0; s < settings.smoothPasses; s++) {
        pts = chaikinClosed(pts);
      }
      pts = simplifyClosedPolygon(pts, settings.simplifyEpsilon * (backdrop ? 2 : 1)).map((p) => ({ ...p }));
      if (pts.length < 3) continue;

      // Clamp back into [0..width] x [0..height]
      for (let i = 0; i < pts.length; i++) {
        pts[i].x = Math.max(0, Math.min(width, pts[i].x));
        pts[i].y = Math.max(0, Math.min(height, pts[i].y));
      }

      const area = signedPolygonArea(pts);
      if (Math.abs(area) < minArea * 0.5) continue;

      contours.push(buildContour(pts, band, area));
    }
  }

  // Sort by band ascending (painter's order), then largest area first
  contours.sort((a, b) => a.colorIndex - b.colorIndex || Math.abs(b.area) - Math.abs(a.area));
  return contours;
}

/**
 * Exact O(W*H) Marching Squares contour extractor on a half-pixel integer grid.
 */
export function extractMarchingSquaresLoops(mask: Uint8Array, w: number, h: number): Point[][] {
  const stride = (w + 2) * 2 + 4;
  // Map packed integer key -> packed next key
  const nextEdge = new Map<number, number>();

  const packEdge = (ix: number, iy: number, edge: EdgeId): number => {
    let hx = 2 * ix;
    let hy = 2 * iy;
    if (edge === 0)
      hy -= 1; // N
    else if (edge === 1)
      hx += 1; // E
    else if (edge === 2)
      hy += 1; // S
    else hx -= 1; // W
    // Shift by +2 so coordinates are always >= 0
    return (hy + 2) * stride + (hx + 2);
  };

  const unpackKey = (key: number): Point => {
    const sy = Math.floor(key / stride);
    const sx = key - sy * stride;
    return { x: (sx - 2) * 0.5, y: (sy - 2) * 0.5 };
  };

  const at = (gx: number, gy: number): number => {
    if (gx < 0 || gy < 0 || gx >= w || gy >= h) return 0;
    return mask[gy * w + gx];
  };

  for (let iy = 0; iy <= h; iy++) {
    for (let ix = 0; ix <= w; ix++) {
      const code = (at(ix - 1, iy - 1) << 3) | (at(ix, iy - 1) << 2) | (at(ix, iy) << 1) | at(ix - 1, iy);
      if (code === 0 || code === 15) continue;
      const segs = MS_TABLE[code];
      for (let s = 0; s < segs.length; s++) {
        const from = packEdge(ix, iy, segs[s][0]);
        const to = packEdge(ix, iy, segs[s][1]);
        nextEdge.set(from, to);
      }
    }
  }

  const visited = new Set<number>();
  const loops: Point[][] = [];

  for (const startKey of nextEdge.keys()) {
    if (visited.has(startKey)) continue;
    const loop: Point[] = [];
    let curr: number | undefined = startKey;
    while (curr !== undefined && !visited.has(curr)) {
      visited.add(curr);
      loop.push(unpackKey(curr));
      curr = nextEdge.get(curr);
    }
    if (loop.length >= 3) {
      loops.push(loop);
    }
  }

  return loops;
}

export function buildContour(points: Point[], colorIndex: number, precomputedArea?: number): Contour {
  const area = precomputedArea ?? signedPolygonArea(points);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let cx = 0;
  let cy = 0;

  for (let i = 0; i < points.length; i++) {
    const { x, y } = points[i];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    cx += x;
    cy += y;
  }

  const inv = 1 / Math.max(1, points.length);
  return {
    trackId: -1,
    colorIndex,
    isHole: area < 0,
    area,
    bbox: { minX, minY, maxX, maxY },
    centroid: { x: cx * inv, y: cy * inv },
    points,
  };
}

export function signedPolygonArea(pts: Point[]): number {
  let sum = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum * 0.5;
}

/** Removes redundant collinear vertices from a closed polygon loop. */
function removeCollinearPoints(pts: Point[]): Point[] {
  const n = pts.length;
  if (n <= 3) return pts.slice();
  const out: Point[] = [];
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n];
    const curr = pts[i];
    const next = pts[(i + 1) % n];
    const cross = (curr.x - prev.x) * (next.y - curr.y) - (curr.y - prev.y) * (next.x - curr.x);
    if (Math.abs(cross) > 1e-4) {
      out.push(curr);
    }
  }
  return out.length >= 3 ? out : pts.slice();
}

/** One pass of Chaikin corner-cutting on a closed loop. */
export function chaikinClosed(pts: Point[]): Point[] {
  const n = pts.length;
  if (n < 3) return pts.slice();
  const out: Point[] = new Array(n * 2);
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    out[i * 2] = { x: 0.75 * a.x + 0.25 * b.x, y: 0.75 * a.y + 0.25 * b.y };
    out[i * 2 + 1] = { x: 0.25 * a.x + 0.75 * b.x, y: 0.25 * a.y + 0.75 * b.y };
  }
  return out;
}

/**
 * Closed-polygon Ramer-Douglas-Peucker simplification.
 * Splits at the two farthest vertices so closed loops have no seam artifact.
 */
export function simplifyClosedPolygon(pts: Point[], epsilon: number): Point[] {
  const n = pts.length;
  if (n <= 4 || epsilon <= 0) return pts.slice();

  // Find vertex farthest from pts[0], then vertex farthest from that one
  let idxA = 0;
  let maxD = -1;
  for (let i = 1; i < n; i++) {
    const d = distSq(pts[0], pts[i]);
    if (d > maxD) {
      maxD = d;
      idxA = i;
    }
  }

  let idxB = idxA;
  maxD = -1;
  for (let i = 0; i < n; i++) {
    const d = distSq(pts[idxA], pts[i]);
    if (d > maxD) {
      maxD = d;
      idxB = i;
    }
  }

  if (idxA === idxB) return pts.slice(0, 3);

  // Split closed ring into two open chains A..B and B..A
  const chain1: Point[] = [];
  for (let i = idxA; ; i = (i + 1) % n) {
    chain1.push(pts[i]);
    if (i === idxB) break;
  }
  const chain2: Point[] = [];
  for (let i = idxB; ; i = (i + 1) % n) {
    chain2.push(pts[i]);
    if (i === idxA) break;
  }

  const epsSq = epsilon * epsilon;
  const simp1 = rdpOpen(chain1, epsSq);
  const simp2 = rdpOpen(chain2, epsSq);

  // Concatenate without duplicating endpoints A and B
  const merged = simp1.slice(0, -1).concat(simp2.slice(0, -1));
  return merged.length >= 3 ? merged : [pts[idxA], pts[idxB], pts[(idxA + Math.floor(n / 2)) % n]];
}

function rdpOpen(pts: Point[], epsSq: number): Point[] {
  if (pts.length <= 2) return pts;
  const first = pts[0];
  const last = pts[pts.length - 1];
  let maxDistSq = -1;
  let splitIdx = -1;

  for (let i = 1; i < pts.length - 1; i++) {
    const d = pointToSegmentDistSq(pts[i], first, last);
    if (d > maxDistSq) {
      maxDistSq = d;
      splitIdx = i;
    }
  }

  if (maxDistSq > epsSq && splitIdx !== -1) {
    const left = rdpOpen(pts.slice(0, splitIdx + 1), epsSq);
    const right = rdpOpen(pts.slice(splitIdx), epsSq);
    return left.slice(0, -1).concat(right);
  }
  return [first, last];
}

function distSq(a: Point, b: Point): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

function pointToSegmentDistSq(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return distSq(p, a);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  const px = a.x + t * dx;
  const py = a.y + t * dy;
  const ex = p.x - px;
  const ey = p.y - py;
  return ex * ex + ey * ey;
}

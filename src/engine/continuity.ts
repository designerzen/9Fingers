import type { Contour, PipelineSettings, Point, VectorFrame, VectorMovie } from './types';
import { buildContour, signedPolygonArea } from './vectorizer';

/**
 * Resamples a closed polygon loop to exactly `targetCount` vertices distributed
 * evenly by arc length, preserving overall silhouette fidelity.
 */
export function resampleClosedPolygon(pts: Point[], targetCount: number): Point[] {
  const n = pts.length;
  if (n === 0 || targetCount < 3) return pts.slice();

  // Compute cumulative edge lengths around the closed loop
  const cum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    cum[i + 1] = cum[i] + Math.hypot(b.x - a.x, b.y - a.y);
  }
  const totalLen = cum[n];
  if (totalLen < 1e-6) {
    return Array.from({ length: targetCount }, () => ({ x: pts[0].x, y: pts[0].y }));
  }

  const out: Point[] = new Array(targetCount);
  const step = totalLen / targetCount;
  let seg = 0;

  for (let k = 0; k < targetCount; k++) {
    const targetDist = k * step;
    while (seg < n - 1 && cum[seg + 1] < targetDist) {
      seg++;
    }
    const segLen = cum[seg + 1] - cum[seg];
    const t = segLen > 1e-9 ? (targetDist - cum[seg]) / segLen : 0;
    const a = pts[seg];
    const b = pts[(seg + 1) % n];
    out[k] = {
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
    };
  }
  return out;
}

/**
 * Finds the cyclic vertex rotation of `curr` (same length as `prev`) that minimizes
 * total squared vertex displacement from `prev`, eliminating morph twisting!
 */
export function alignPolygonRotation(prev: Point[], curr: Point[]): Point[] {
  const n = prev.length;
  if (n !== curr.length || n < 3) return curr;

  let bestShift = 0;
  let bestCost = Infinity;

  for (let shift = 0; shift < n; shift++) {
    let cost = 0;
    for (let i = 0; i < n; i += Math.ceil(n / 96)) {
      const a = prev[i];
      const b = curr[(i + shift) % n];
      const dx = a.x - b.x;
      const dy = a.y - b.y;
      cost += dx * dx + dy * dy;
      if (cost >= bestCost) break;
    }
    if (cost < bestCost) {
      bestCost = cost;
      bestShift = shift;
    }
  }

  if (bestShift === 0) return curr;
  const aligned: Point[] = new Array(n);
  for (let i = 0; i < n; i++) {
    aligned[i] = curr[(i + bestShift) % n];
  }
  return aligned;
}

/**
 * Canonicalizes a standalone contour's starting vertex to the topmost-leftmost vertex
 * so newly born shapes start at a deterministic anchor.
 */
function canonicalizeStart(pts: Point[]): Point[] {
  const n = pts.length;
  if (n < 3) return pts;
  let best = 0;
  for (let i = 1; i < n; i++) {
    if (pts[i].y < pts[best].y || (pts[i].y === pts[best].y && pts[i].x < pts[best].x)) {
      best = i;
    }
  }
  if (best === 0) return pts;
  return pts.slice(best).concat(pts.slice(0, best));
}

/**
 * Links contours across consecutive frames into persistent `trackId`s,
 * aligns vertex indices for continuous morphing & P-frame delta compression,
 * and quantizes coordinates cleanly to the integer grid.
 */
export function trackAndStabilizeFrames(
  rawFrames: Array<{ index: number; time: number; contours: Contour[] }>,
  settings: PipelineSettings,
  sources?: { imageData: ImageData }[],
): VectorFrame[] {
  let nextTrackId = 1;
  const frames: VectorFrame[] = [];
  const diag = Math.hypot(settings.width, settings.height);

  for (let fIdx = 0; fIdx < rawFrames.length; fIdx++) {
    const raw = rawFrames[fIdx];
    const prevFrame = fIdx > 0 ? frames[fIdx - 1] : null;
    const isKeyframe =
      fIdx === 0 || (settings.keyframeInterval > 0 && fIdx % settings.keyframeInterval === 0);

    // Prepare contours (if morphLock is on, scale vertex count by perimeter so tiny details
    // like wheels/eyes aren't bloated and large silhouettes keep sharp detail!)
    const prepared: Contour[] = raw.contours.map((c) => {
      let pts = c.points;
      if (settings.morphLock) {
        const perim = polygonPerimeter(pts);
        const targetN = Math.max(10, Math.min(settings.morphVertices, Math.round(perim / 5)));
        pts = resampleClosedPolygon(pts, targetN);
      }
      pts = canonicalizeStart(pts);
      return buildContour(pts, c.colorIndex);
    });

    if (prevFrame) {
      const flow =
        sources && settings.engine !== 'triangles'
          ? blockFlow(sources[fIdx - 1].imageData, sources[fIdx].imageData)
          : null;
      const buckets = new Map<number, number[]>();
      prepared.forEach((c, i) => {
        if (!buckets.has(c.colorIndex)) buckets.set(c.colorIndex, []);
        buckets.get(c.colorIndex)!.push(i);
      });
      // Greedy minimum-cost bipartite matching between prevFrame.contours and prepared
      const candidates: Array<{ pi: number; ci: number; cost: number }> = [];
      for (let pi = 0; pi < prevFrame.contours.length; pi++) {
        const pc = prevFrame.contours[pi];
        const { x: dx, y: dy } = flow?.(pc.centroid) ?? { x: 0, y: 0 };
        const b = pc.bbox;
        const predicted = { minX: b.minX + dx, maxX: b.maxX + dx, minY: b.minY + dy, maxY: b.maxY + dy };
        const radius = Math.max(6, Math.sqrt(Math.abs(pc.area)) * 1.6, diag * 0.025);
        for (const ci of buckets.get(pc.colorIndex) ?? []) {
          const cc = prepared[ci];
          if (pc.colorIndex !== cc.colorIndex || pc.isHole !== cc.isHole) continue;

          const distance = Math.hypot(pc.centroid.x + dx - cc.centroid.x, pc.centroid.y + dy - cc.centroid.y);
          if (distance > radius) continue;
          const distNorm = distance / diag;
          if (distNorm > 0.35) continue;

          const areaRatio =
            Math.abs(pc.area) > 1 && Math.abs(cc.area) > 1
              ? Math.max(Math.abs(pc.area), Math.abs(cc.area)) /
                Math.min(Math.abs(pc.area), Math.abs(cc.area))
              : 10;
          if (areaRatio > 4.5) continue;

          const iou = bboxIoU(predicted, cc.bbox);
          const cost = distNorm * 2.0 + (1 - iou) * 1.2 + Math.log(areaRatio) * 0.4;
          candidates.push({ pi, ci, cost });
        }
      }

      candidates.sort((a, b) => a.cost - b.cost);
      const matchedPrev = new Set<number>();
      const matchedCurr = new Set<number>();

      for (const cand of candidates) {
        if (matchedPrev.has(cand.pi) || matchedCurr.has(cand.ci)) continue;
        matchedPrev.add(cand.pi);
        matchedCurr.add(cand.ci);

        const pc = prevFrame.contours[cand.pi];
        const cc = prepared[cand.ci];
        cc.trackId = pc.trackId;

        // If morphLock is active, match exact vertex count of previous track & align rotation!
        let pts = cc.points;
        if (settings.morphLock && pts.length !== pc.points.length) {
          pts = resampleClosedPolygon(pts, pc.points.length);
        }
        // Preserve every corner when the previous track needs a few more
        // vertices. Only insert exact integer midpoints on straight edges.
        if (!settings.morphLock && pts.length < pc.points.length && pc.points.length <= pts.length * 1.2) {
          const expanded: Point[] = [];
          let remaining = pc.points.length - pts.length;
          pts.forEach((p, i) => {
            expanded.push(p);
            const q = pts[(i + 1) % pts.length];
            const x = (p.x + q.x) / 2,
              y = (p.y + q.y) / 2;
            if (remaining && Number.isInteger(x) && Number.isInteger(y)) {
              expanded.push({ x, y });
              remaining--;
            }
          });
          if (!remaining) pts = expanded;
        }
        // Ensure identical winding direction
        if (Math.sign(signedPolygonArea(pts)) !== Math.sign(pc.area)) {
          pts = pts.slice().reverse();
        }
        if (pts.length === pc.points.length) {
          pts = alignPolygonRotation(pc.points, pts);
          // Subtle vertex temporal damping on tiny sub-pixel jitter
          if (settings.temporalSmooth > 0) {
            const damp = Math.min(0.4, settings.temporalSmooth * 0.45);
            pts = pts.map((p, idx) => {
              const prevP = pc.points[idx];
              const d = Math.hypot(p.x - prevP.x, p.y - prevP.y);
              // Damp micro-jitter (< 3px), let fast motion move freely!
              if (d < 3.0) {
                return {
                  x: p.x * (1 - damp) + prevP.x * damp,
                  y: p.y * (1 - damp) + prevP.y * damp,
                };
              }
              return p;
            });
          }
        }

        const updated = buildContour(pts, cc.colorIndex);
        updated.trackId = pc.trackId;
        prepared[cand.ci] = updated;
      }
    }

    // Assign fresh trackIds to newly born shapes & snap coordinates to integer grid
    for (let i = 0; i < prepared.length; i++) {
      const c = prepared[i];
      if (c.trackId === -1) {
        c.trackId = nextTrackId++;
      }
      // Quantize to integer coordinates (matching our .9f binary grid cleanly!)
      c.points = c.points.map((p) => ({
        x: Math.max(0, Math.min(settings.width, Math.round(p.x))),
        y: Math.max(0, Math.min(settings.height, Math.round(p.y))),
      }));
    }

    frames.push({
      index: raw.index,
      time: raw.time,
      isKeyframe,
      contours: prepared,
    });
  }

  return frames;
}

export interface InterpolatedContour {
  trackId: number;
  colorIndex: number;
  isHole: boolean;
  opacity: number;
  points: Point[];
}

/**
 * Evaluates a VectorMovie at any continuous fractional frame position `frameFloat`
 * (e.g. 60 FPS playback from a 10 FPS vector stream!), smoothly morphing matched tracks
 * and gracefully scaling/fading appearing or disappearing shapes.
 */
export function evaluateMovieAtFrame(
  movie: VectorMovie,
  frameFloat: number,
  interpolate: boolean,
): InterpolatedContour[] {
  const count = movie.frames.length;
  if (count === 0) return [];
  if (count === 1 || !interpolate) {
    const idx = ((Math.floor(frameFloat) % count) + count) % count;
    return movie.frames[idx].contours.map((c) => ({
      trackId: c.trackId,
      colorIndex: c.colorIndex,
      isHole: c.isHole,
      opacity: 1,
      points: c.points,
    }));
  }

  const wrapped = ((frameFloat % count) + count) % count;
  const i0 = Math.floor(wrapped);
  const i1 = (i0 + 1) % count;
  const rawT = wrapped - i0;
  // Smooth Hermite blend (subtle acceleration/deceleration feels liquid without lagging)
  const t = rawT * rawT * (3 - 2 * rawT);

  const f0 = movie.frames[i0];
  const f1 = movie.frames[i1];

  const map1 = new Map<number, Contour>();
  for (const c of f1.contours) map1.set(c.trackId, c);

  const usedIn1 = new Set<number>();
  const out: InterpolatedContour[] = [];

  for (const c0 of f0.contours) {
    const c1 = map1.get(c0.trackId);
    if (c1) {
      usedIn1.add(c1.trackId);
      const pts = morphPoints(c0.points, c1.points, t);
      out.push({
        trackId: c0.trackId,
        colorIndex: c0.colorIndex,
        isHole: c0.isHole,
        opacity: 1,
        points: pts,
      });
    } else if (t < 0.98) {
      // Disappearing track: gently collapse toward centroid & fade out
      const shrink = 1 - t * 0.35;
      out.push({
        trackId: c0.trackId,
        colorIndex: c0.colorIndex,
        isHole: c0.isHole,
        opacity: 1 - t,
        points: scaleAroundCentroid(c0.points, c0.centroid, shrink),
      });
    }
  }

  // Newly appearing tracks in frame 1: gently grow & fade in
  for (const c1 of f1.contours) {
    if (usedIn1.has(c1.trackId)) continue;
    if (t > 0.02) {
      const grow = 0.65 + t * 0.35;
      out.push({
        trackId: c1.trackId,
        colorIndex: c1.colorIndex,
        isHole: c1.isHole,
        opacity: t,
        points: scaleAroundCentroid(c1.points, c1.centroid, grow),
      });
    }
  }

  out.sort((a, b) => a.colorIndex - b.colorIndex);
  return out;
}

function morphPoints(a: Point[], b: Point[], t: number): Point[] {
  if (t === 0) return a;
  if (a.length === b.length) {
    const out: Point[] = new Array(a.length);
    const inv = 1 - t;
    for (let i = 0; i < a.length; i++) {
      out[i] = {
        x: a[i].x * inv + b[i].x * t,
        y: a[i].y * inv + b[i].y * t,
      };
    }
    return out;
  }
  let pair = aligned.get(a);
  if (!pair || pair.target !== b) {
    const n = Math.max(a.length, b.length);
    const from = resampleClosedPolygon(a, n);
    pair = { target: b, from, to: alignPolygonRotation(from, resampleClosedPolygon(b, n)) };
    aligned.set(a, pair);
  }
  return morphPoints(pair.from, pair.to, t);
}

function scaleAroundCentroid(pts: Point[], c: Point, scale: number): Point[] {
  return pts.map((p) => ({
    x: c.x + (p.x - c.x) * scale,
    y: c.y + (p.y - c.y) * scale,
  }));
}

function polygonPerimeter(pts: Point[]): number {
  let len = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    len += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return len;
}

function bboxIoU(
  a: { minX: number; minY: number; maxX: number; maxY: number },
  b: { minX: number; minY: number; maxX: number; maxY: number },
): number {
  const ix1 = Math.max(a.minX, b.minX);
  const iy1 = Math.max(a.minY, b.minY);
  const ix2 = Math.min(a.maxX, b.maxX);
  const iy2 = Math.min(a.maxY, b.maxY);
  const iw = Math.max(0, ix2 - ix1);
  const ih = Math.max(0, iy2 - iy1);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const areaA = Math.max(1, (a.maxX - a.minX) * (a.maxY - a.minY));
  const areaB = Math.max(1, (b.maxX - b.minX) * (b.maxY - b.minY));
  return inter / (areaA + areaB - inter);
}

const aligned = new WeakMap<Point[], { target: Point[]; from: Point[]; to: Point[] }>();

// Sparse forward flow, cached per occupied block. A coarse-to-fine patch
// search predicts where to look for a matching contour in the next frame.
export function blockFlow(a: ImageData, b: ImageData) {
  const cache = new Map<number, Point>();
  const { width: w, height: h } = a;
  return (p: Point) => {
    const x = Math.floor(p.x / 8) * 8 + 4,
      y = Math.floor(p.y / 8) * 8 + 4,
      key = y * (w + 8) + x;
    const hit = cache.get(key);
    if (hit) return hit;
    let best = Infinity,
      result = { x: 0, y: 0 };
    for (const step of [4, 2, 1]) {
      const origin = result,
        r = step === 4 ? 12 : step;
      for (let dy = origin.y - r; dy <= origin.y + r; dy += step)
        for (let dx = origin.x - r; dx <= origin.x + r; dx += step) {
          let loss = Math.abs(dx) + Math.abs(dy);
          for (let j = y - 6; j <= y + 6; j += 3)
            for (let i = x - 6; i <= x + 6; i += 3) {
              if (i < 0 || j < 0 || i >= w || j >= h) continue;
              if (i + dx < 0 || j + dy < 0 || i + dx >= w || j + dy >= h) {
                loss += 255;
                continue;
              }
              const k = 4 * (j * w + i),
                l = k + 4 * (dy * w + dx);
              for (let c = 0; c < 3; c++) loss += Math.abs(a.data[k + c] - b.data[l + c]);
            }
          if (loss < best) {
            best = loss;
            result = { x: dx, y: dy };
          }
        }
    }
    cache.set(key, result);
    return result;
  };
}

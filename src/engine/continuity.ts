import type { Contour, Point, VectorFrame, VectorMovie } from './types';
import type { Flow } from './motion';
import { buildContour, carryPolygon, fitLoop, type Loop } from './vectorizer';
import { player, type PlayFrame, type PlayMovie, type PlayShape } from './player';

const CELL = 6;

/**
 * Finds which loop continues which contour. Every contour votes for the loops
 * its own outline lands on after motion, so shapes that split, merge or deform
 * still find their heir where comparing centres or areas would lose them.
 */
function matchLoops(previous: Contour[], expected: Point[][], loops: Loop[]): Map<number, number> {
  const cells = new Map<number, Set<number>>();
  const key = (x: number, y: number) => Math.floor(x / CELL + 1000) * 100_000 + Math.floor(y / CELL + 1000);
  loops.forEach((loop, id) => {
    for (let i = 0; i < loop.x.length; i += 2) {
      const k = key(loop.x[i], loop.y[i]);
      if (!cells.has(k)) cells.set(k, new Set());
      cells.get(k)!.add(id);
    }
  });
  const pairs: { from: number; to: number; score: number }[] = [];
  previous.forEach((contour, from) => {
    const points = expected[from];
    const votes = new Map<number, number>();
    const outline = new Set<number>();
    let samples = 0;
    points.forEach((p, i) => {
      const q = points[(i + 1) % points.length];
      const steps = Math.max(1, Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) / 4));
      for (let s = 0; s < steps; s++) {
        const x = p.x + ((q.x - p.x) * s) / steps,
          y = p.y + ((q.y - p.y) * s) / steps;
        const near = new Set<number>();
        for (let j = -1; j <= 1; j++)
          for (let k = -1; k <= 1; k++) {
            const cell = key(x + k * CELL, y + j * CELL);
            outline.add(cell);
            for (const id of cells.get(cell) ?? []) near.add(id);
          }
        for (const id of near) votes.set(id, (votes.get(id) ?? 0) + 1);
        samples++;
      }
    });
    for (const [to, n] of votes) {
      const { area, x, y } = loops[to];
      if (area < 0 !== contour.isHole) continue;
      let covered = 0;
      for (let i = 0; i < x.length; i += 2) covered += Number(outline.has(key(x[i], y[i])));
      covered /= Math.ceil(x.length / 2);
      const ratio = Math.min(Math.abs(area / contour.area), Math.abs(contour.area / area));
      // Share of the old outline that is still here, share of the new one that is not
      // new, and how alike the two are in size.
      const score = n / samples + covered + 0.5 * Math.sqrt(ratio);
      if (n / samples > 0.75 && covered > 0.75 && ratio > 0.12) pairs.push({ from, to, score });
    }
  });
  pairs.sort((a, b) => b.score - a.score);
  const heirs = new Map<number, number>(),
    taken = new Set<number>();
  for (const { from, to } of pairs) {
    if (taken.has(from) || heirs.has(to)) continue;
    heirs.set(to, from);
    taken.add(from);
  }
  return heirs;
}

/** Typical motion along an outline. */
function drift(points: Point[], flow: Flow): Point {
  const moves = points.map(flow);
  const middle = (v: number[]) => v.sort((a, b) => a - b)[v.length >> 1];
  return { x: middle(moves.map((m) => m.x)), y: middle(moves.map((m) => m.y)) };
}

/** Hands out track ids and builds each frame's contours from the one before it. */
export class Tracker {
  private nextId = 1;
  constructor(private readonly grid: number) {}

  /** `loops` is grouped by colour index. Pass no previous frame at the start of a scene. */
  frame(loops: Loop[][], previous: Contour[] | null, flow: Flow | null): Contour[] {
    const out: Contour[] = [];
    for (let band = 1; band < loops.length; band++) {
      const old = previous?.filter((c) => c.colorIndex === band) ?? [];
      const expected = old.map((c) =>
        c.points.map((p) => {
          const d = flow?.(p);
          return d ? { x: p.x + d.x, y: p.y + d.y } : p;
        }),
      );
      const heirs = matchLoops(old, expected, loops[band]);
      const carried: (Contour | undefined)[] = [],
        born: Contour[] = [];
      loops[band].forEach((loop, id) => {
        const from = heirs.get(id);
        if (from !== undefined) {
          const knots = carryPolygon(loop, old[from].points, expected[from], this.grid);
          if (knots) {
            const contour = buildContour(knots.points, band);
            contour.trackId = old[from].trackId;
            contour.from = knots.from;
            carried[from] = contour;
            return;
          }
        }
        const knots = fitLoop(loop, this.grid);
        if (!knots) return;
        const contour = buildContour(knots.points, band);
        born.push({
          ...contour,
          trackId: this.nextId++,
          ...(flow && { enter: drift(contour.points, flow) }),
        });
      });
      if (flow) old.forEach((c, i) => carried[i] || (c.exit = drift(c.points, flow)));
      for (const c of carried) if (c) out.push(c);
      out.push(...born);
    }
    return out;
  }

  /** Links contours that were built without tracking, such as triangle tiles, when nothing moved. */
  adopt(contours: Contour[], previous: Contour[] | null): Contour[] {
    const key = (c: Contour) => c.colorIndex + ':' + c.points.map((p) => p.x + ',' + p.y).join(' ');
    const old = new Map(previous?.map((c) => [key(c), c]));
    const kept = new Map<Contour, Contour>(),
      born: Contour[] = [];
    for (const c of contours) {
      const same = old.get(key(c));
      if (same && !kept.has(same)) kept.set(same, { ...same, from: same.points.map((_, i) => i) });
      else born.push({ ...c, trackId: this.nextId++ });
    }
    const list = (previous ?? []).flatMap((c) => kept.get(c) ?? []).concat(born);
    return list.sort((a, b) => a.colorIndex - b.colorIndex);
  }
}

export interface InterpolatedContour {
  colorIndex: number;
  points: Point[];
}

/** Palette in force at a frame. Scenes can each have their own. */
export function paletteAt(movie: VectorMovie, frame: number): string[] {
  const n = movie.frames.length;
  return movie.frames[((Math.floor(frame) % n) + n) % n]?.palette ?? movie.palette;
}

// The player works on flat arrays and parent links. Build them once per movie.
const prepared = new WeakMap<VectorFrame[], PlayMovie>();
export function toPlayMovie(movie: VectorMovie): PlayMovie {
  let play = prepared.get(movie.frames);
  if (play && play.frames.length === movie.frames.length) return play;
  let before = new Map<number, PlayShape>();
  const frames = movie.frames.map((frame, i): PlayFrame => {
    const cut = i === 0 || frame.isKeyframe;
    const now = new Map<number, PlayShape>();
    const shapes = frame.contours.map((c) => {
      const parent = cut ? undefined : before.get(c.trackId);
      const from = c.from ?? c.points.map((_, k) => k);
      const linked =
        parent &&
        parent.color === c.colorIndex &&
        from.some((v) => v >= 0) &&
        (c.from ? Math.max(...from) < parent.points.length / 2 : parent.points.length === 2 * from.length);
      const shape: PlayShape = { color: c.colorIndex, points: c.points.flatMap((p) => [p.x, p.y]) };
      if (c.enter) shape.enter = [c.enter.x, c.enter.y];
      if (c.exit) shape.exit = [c.exit.x, c.exit.y];
      if (linked) {
        // Sharing the array marks the shape as standing still.
        const still = shape.points.length === parent.points.length;
        if (still && shape.points.every((v, k) => v === parent.points[k])) shape.points = parent.points;
        Object.assign(shape, { parent, from });
      }
      now.set(c.trackId, shape);
      return shape;
    });
    before = now;
    return { cut, palette: frame.palette ?? movie.palette, shapes };
  });
  play = { width: movie.width, height: movie.height, fps: movie.fps, grid: movie.quantScale, frames };
  prepared.set(movie.frames, play);
  return play;
}

/** Contours at any fractional frame, in painting order. */
export function evaluateMovieAtFrame(
  movie: VectorMovie,
  position: number,
  interpolate: boolean,
): InterpolatedContour[] {
  return player.shapesAt(toPlayMovie(movie), position, interpolate).map(({ color, points }) => {
    const out: Point[] = [];
    for (let i = 0; i < points.length; i += 2) out.push({ x: points[i], y: points[i + 1] });
    return { colorIndex: color, points: out };
  });
}

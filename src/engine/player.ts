/**
 * The .9f decoder and in-betweener. The studio runs it directly and every
 * exported SVG embeds its source text, so both always draw the same thing.
 *
 * Everything lives inside one function because `Function.toString()` has to
 * capture all of it. Do not reference imports or module scope from in here.
 */

/** Flat [x0, y0, x1, y1, ...] in pixels. */
export type Coords = number[];
export interface PlayShape {
  color: number;
  points: Coords;
  /** For each vertex, the vertex it continues in the previous frame, or -1. Absent on new shapes. */
  from?: number[];
  /** The shape it continues in the previous frame. */
  parent?: PlayShape;
  /** Whole-pixel motion into this frame for a shape without a parent. */
  enter?: Coords;
  /** Whole-pixel motion out of this frame for a shape nothing continues. */
  exit?: Coords;
}
export interface PlayFrame {
  cut: boolean;
  palette: string[];
  shapes: PlayShape[];
}
export interface PlayMovie {
  width: number;
  height: number;
  fps: number;
  grid: number;
  frames: PlayFrame[];
}

export function createPlayer() {
  /**
   * Adaptive binary range decoder. Each bit has a context whose estimate is the
   * mean of a fast and a slow learner. Must mirror RangeEncoder in codec.ts.
   */
  function decode(bytes: Uint8Array): PlayMovie {
    let pos = 4;
    const byte = () => bytes[pos++] ?? 0;
    const u16 = () => byte() | (byte() << 8);
    const width = u16(),
      height = u16(),
      fps = u16() / 100,
      grid = byte() || 1,
      count = u16() + byte() * 65536;
    const fast = new Uint16Array(4096).fill(32768),
      slow = new Uint16Array(4096).fill(32768);
    let range = 0xffffffff,
      code = 0;
    byte();
    for (let i = 0; i < 4; i++) code = ((code << 8) | byte()) >>> 0;
    const bit = (c: number) => {
      const split = (range >>> 12) * Math.max(1, (fast[c] + slow[c]) >>> 5);
      let b = 0;
      if (code < split) {
        range = split;
        fast[c] += (65535 - fast[c]) >> 4;
        slow[c] += (65535 - slow[c]) >> 7;
      } else {
        code -= split;
        range -= split;
        fast[c] -= fast[c] >> 4;
        slow[c] -= slow[c] >> 7;
        b = 1;
      }
      while (range < 0x1000000) {
        code = ((code << 8) | byte()) >>> 0;
        range = (range << 8) >>> 0;
      }
      if (pos > bytes.length + 8) throw Error('Unexpected end of .9f data');
      return b;
    };
    // Exp-Golomb with a context per prefix bit and for the top two suffix bits.
    const uint = (c: number) => {
      let n = 0;
      while (n < 20 && bit(c + n)) n++;
      let v = 1;
      for (let i = n - 1; i >= 0; i--) v = v * 2 + bit(c + 20 + (n - i < 3 ? 2 * n + (n - i) : 0));
      return v - 1;
    };
    const int = (c: number) => {
      if (!bit(c)) return 0;
      const sign = bit(c + 1);
      const v = uint(c + 2) + 1;
      return sign ? -v : v;
    };
    const tree = (c: number, bits: number) => {
      let v = 1;
      for (let i = 0; i < bits; i++) v = v * 2 + bit(c + v);
      return v - (1 << bits);
    };
    const size = (v: number) => (v ? (Math.abs(v) < 4 * grid ? 1 : 2) : 0);

    let driftX = 0,
      driftY = 0;
    const drift = () => {
      if (bit(28)) {
        driftX += int(3500);
        driftY += int(3560);
      }
      return [driftX, driftY];
    };

    const frames: PlayFrame[] = [];
    let before: PlayShape[] = [],
      palette: string[] = [];
    for (let f = 0; f < count; f++) {
      const cut = bit(0) === 1;
      if (cut) {
        before = [];
        if (bit(1)) {
          palette = [];
          for (let n = tree(1100, 6) + 1; n > 0; n--) {
            let hex = '#';
            for (let i = 0; i < 3; i++)
              hex += tree(1200 + 256 * i, 8)
                .toString(16)
                .padStart(2, '0');
            palette.push(hex);
          }
        }
      }
      if (!palette.length) throw Error('This .9f file is damaged');
      const shapes: PlayShape[] = [];
      let last = 0;
      for (const old of before) {
        const state = bit(2 + last) ? 1 + bit(5) : 0; // 0 still, 1 changed, 2 gone
        last = state;
        if (state === 2) {
          old.exit = drift();
          continue;
        }
        const q = old.points,
          n = q.length / 2;
        if (!state) {
          shapes.push({ color: old.color, points: q, from: q.slice(n).map((_, i) => i), parent: old });
          continue;
        }
        const points: Coords = [],
          from: number[] = [];
        let dx = 0,
          dy = 0,
          moved = 0,
          dropped = 0,
          x = 0,
          y = 0;
        for (let i = 0; i < n; i++) {
          if (bit(8 + dropped)) {
            dropped = 1;
            continue;
          }
          dropped = 0;
          const still = !dx && !dy;
          if (bit(10 + moved * 2 + (still ? 1 : 0))) {
            if (!still && !bit(20 + moved)) dx = dy = 0;
            else {
              const c = 100 + 60 * size(Math.abs(dx) + Math.abs(dy));
              const rx = int(c);
              dx += rx;
              dy += int(c + 300 + 60 * size(rx));
            }
            moved = 1;
          } else moved = 0;
          x = Math.round(q[2 * i] * grid) + dx;
          y = Math.round(q[2 * i + 1] * grid) + dy;
          points.push(x / grid, y / grid);
          from.push(i);
          for (let run = 0; bit(24 + Math.min(run, 3)); run++) {
            const ax = int(800);
            x += ax;
            y += int(860 + 60 * size(ax));
            points.push(x / grid, y / grid);
            from.push(-1);
          }
        }
        shapes.push({ color: old.color, points, from, parent: old });
      }
      let color = 1;
      for (let births = uint(30); births > 0; births--) {
        if (bit(29)) color = tree(2068, 6);
        if (color >= palette.length) throw Error('This .9f file is damaged');
        const enter = before.length ? drift() : [0, 0];
        const points: Coords = [];
        let x = 0,
          y = 0,
          dx = 0,
          dy = 0;
        const n = uint(2200) + 3;
        for (let i = 0; i < n; i++) {
          if (i) {
            const s = (v: number) => (v ? (v > 0 ? 1 : 2) : 0);
            const c = 2300 + 60 * (s(dx) + 3 * s(dy));
            dx = int(c);
            dy = int(c + 540);
            x += dx;
            y += dy;
          } else {
            x = int(2250);
            y = int(2250);
          }
          points.push(x / grid, y / grid);
        }
        shapes.push({ color, points, enter });
      }
      // Array sort is stable, so shapes of one colour keep their order.
      shapes.sort((a, b) => a.color - b.color);
      frames.push({ cut, palette, shapes });
      before = shapes;
    }
    return { width, height, fps, grid, frames };
  }

  /**
   * Pairs every vertex of a shape with its position one frame earlier. Vertices
   * that were added or removed in between sit on the matching edge, so they
   * grow out of it or sink into it.
   */
  function pair(shape: PlayShape): [Coords, Coords] {
    const old = shape.parent!.points,
      now = shape.points,
      from = shape.from!;
    const n = from.length,
      m = old.length / 2;
    const keep: number[] = [];
    from.forEach((v, i) => {
      if (v >= 0) keep.push(i);
    });
    const a: Coords = [],
      b: Coords = [];
    const chain = (pts: Coords, start: number, end: number, total: number) => {
      const at = [0],
        xy = [pts[2 * start], pts[2 * start + 1]];
      for (let i = start, sum = 0; i !== end;) {
        const j = (i + 1) % total;
        sum += Math.hypot(pts[2 * j] - pts[2 * i], pts[2 * j + 1] - pts[2 * i + 1]) + 1e-6;
        at.push(sum);
        xy.push(pts[2 * j], pts[2 * j + 1]);
        i = j;
      }
      const length = at[at.length - 1];
      return { at: at.map((v) => v / length), xy };
    };
    const sample = ({ at, xy }: { at: number[]; xy: Coords }, t: number, out: Coords) => {
      let k = 1;
      while (k < at.length - 1 && at[k] < t) k++;
      const u = Math.min(1, (t - at[k - 1]) / (at[k] - at[k - 1]));
      out.push(
        xy[2 * k - 2] + (xy[2 * k] - xy[2 * k - 2]) * u,
        xy[2 * k - 1] + (xy[2 * k + 1] - xy[2 * k - 1]) * u,
      );
    };
    keep.forEach((i, k) => {
      const j = keep[(k + 1) % keep.length];
      a.push(old[2 * from[i]], old[2 * from[i] + 1]);
      b.push(now[2 * i], now[2 * i + 1]);
      const added = (j - i + n) % n || n,
        removed = (from[j] - from[i] + m) % m || m;
      if (added === 1 && removed === 1) return;
      if (keep.length === 1) return;
      const p = chain(old, from[i], from[j], m),
        q = chain(now, i, j, n);
      const stops = [...p.at.slice(1, -1), ...q.at.slice(1, -1)].sort((u, v) => u - v);
      for (const t of stops) {
        sample(p, t, a);
        sample(q, t, b);
      }
    });
    return [a, b];
  }

  const slide = (shape: PlayShape, by: Coords | undefined, t: number): PlayShape =>
    by && (by[0] || by[1])
      ? { color: shape.color, points: shape.points.map((v, i) => v + by[i % 2] * t) }
      : shape;

  const pairs = new WeakMap<PlayShape, [Coords, Coords]>();
  /** Shapes to draw at a fractional frame, in painting order. */
  function shapesAt(movie: PlayMovie, position: number, interpolate: boolean): PlayShape[] {
    const count = movie.frames.length;
    if (!count) return [];
    const wrapped = ((position % count) + count) % count,
      index = Math.floor(wrapped),
      t = wrapped - index;
    const now = movie.frames[index],
      next = movie.frames[index + 1];
    // Hold across cuts and at the loop point instead of melting between scenes.
    if (!interpolate || t < 1e-4 || !next || next.cut) return now.shapes;
    const alive = new Set<PlayShape>();
    const out: PlayShape[] = [];
    for (const shape of next.shapes) {
      if (!shape.parent) {
        if (t >= 0.5) out.push(slide(shape, shape.enter, t - 1));
        continue;
      }
      alive.add(shape.parent);
      if (shape.parent.points === shape.points) {
        out.push(shape);
        continue;
      }
      let ends = pairs.get(shape);
      if (!ends) pairs.set(shape, (ends = pair(shape)));
      const [a, b] = ends;
      out.push({ color: shape.color, points: a.map((v, i) => v + (b[i] - v) * t) });
    }
    if (t < 0.5) for (const shape of now.shapes) if (!alive.has(shape)) out.push(slide(shape, shape.exit, t));
    return out.sort((a, b) => a.color - b.color);
  }

  /**
   * SVG path data for one closed shape. `smooth` rounds gentle bends into curves
   * and leaves real corners sharp.
   */
  function pathData(points: Coords, smooth: boolean, digits = 1): string {
    const n = points.length / 2;
    if (n < 3) return '';
    const f = (v: number) => String(+v.toFixed(digits));
    if (!smooth) {
      let d = '';
      for (let i = 0; i < n; i++) d += (i ? 'L' : 'M') + f(points[2 * i]) + ' ' + f(points[2 * i + 1]);
      return d + 'Z';
    }
    return (
      curve(points)
        .map((c, i) => (i ? (c.length > 2 ? 'Q' : 'L') : 'M') + c.map(f).join(' '))
        .join('') + 'Z'
    );
  }

  /** Start point, then [x, y] lines and [cx, cy, x, y] curves. */
  function curve(points: Coords): number[][] {
    const n = points.length / 2;
    const at = (i: number) => [points[2 * (i % n)], points[2 * (i % n) + 1]];
    const mid = (p: number[], q: number[]) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    const out = [mid(at(n - 1), at(0))];
    for (let i = 0; i < n; i++) {
      const p = at(i + n - 1),
        c = at(i),
        q = at(i + 1);
      const ux = c[0] - p[0],
        uy = c[1] - p[1],
        vx = q[0] - c[0],
        vy = q[1] - c[1];
      const bend = (ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy) || 1);
      if (bend < 0.55) out.push(c, mid(c, q));
      else out.push([...c, ...mid(c, q)]);
    }
    return out;
  }

  return { decode, shapesAt, pathData, curve };
}

export const player = createPlayer();

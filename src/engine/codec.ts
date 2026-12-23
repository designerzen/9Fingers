import type { CompressionStats, Contour, VectorFrame, VectorMovie } from './types';
import { hexToRgb } from './color';
import { decodeLegacy } from './codecLegacy';
import { toPlayMovie } from './continuity';
import { player, type PlayShape } from './player';
import { buildContour } from './vectorizer';

const MAGIC = '9FV3';
const LEGACY_GZIP = '9FGZ';

/** Adaptive binary range coder. Contexts and learning rates must match `decode` in player.ts. */
class RangeEncoder {
  private readonly out: number[] = [];
  private low = 0;
  private range = 0xffffffff;
  private held = 0;
  private pending = 1;
  private readonly fast = new Uint16Array(4096).fill(32768);
  private readonly slow = new Uint16Array(4096).fill(32768);

  bit(c: number, b: number | boolean) {
    const { fast, slow } = this;
    const split = (this.range >>> 12) * Math.max(1, (fast[c] + slow[c]) >>> 5);
    if (b) {
      this.low += split;
      this.range -= split;
      fast[c] -= fast[c] >> 4;
      slow[c] -= slow[c] >> 7;
    } else {
      this.range = split;
      fast[c] += (65535 - fast[c]) >> 4;
      slow[c] += (65535 - slow[c]) >> 7;
    }
    while (this.range < 0x1000000) {
      this.shift();
      this.range = (this.range << 8) >>> 0;
    }
  }

  private shift() {
    // A run of 0xff bytes has to wait until we know whether a carry ripples through it.
    if (this.low < 0xff000000 || this.low > 0xffffffff) {
      const carry = this.low > 0xffffffff ? 1 : 0;
      for (; this.pending > 0; this.pending--) {
        this.out.push((this.held + carry) & 255);
        this.held = 255;
      }
      this.held = Math.floor(this.low / 0x1000000) & 255;
    }
    this.pending++;
    this.low = (this.low % 0x1000000) * 256;
  }

  uint(c: number, v: number) {
    const n = 31 - Math.clz32(v + 1);
    for (let i = 0; i < n; i++) this.bit(c + i, 1);
    this.bit(c + n, 0);
    for (let i = n - 1; i >= 0; i--) this.bit(c + 20 + (n - i < 3 ? 2 * n + (n - i) : 0), ((v + 1) >> i) & 1);
  }

  int(c: number, v: number) {
    this.bit(c, v !== 0);
    if (!v) return;
    this.bit(c + 1, v < 0);
    this.uint(c + 2, Math.abs(v) - 1);
  }

  tree(c: number, bits: number, v: number) {
    let node = 1;
    for (let i = bits - 1; i >= 0; i--) {
      const b = (v >> i) & 1;
      this.bit(c + node, b);
      node = node * 2 + b;
    }
  }

  finish() {
    for (let i = 0; i < 5; i++) this.shift();
    let end = this.out.length;
    // The decoder reads zeros past the end, but only a few before it reports a truncated file.
    while (end && this.out.length - end < 8 && !this.out[end - 1]) end--;
    return Uint8Array.from(this.out.slice(0, end));
  }
}

/**
 * Encodes a movie as `9FV3`. Shapes carried over from the previous frame store
 * only which vertices moved, vanished or appeared, and a vertex that moves with
 * its neighbour costs a fraction of a bit.
 */
export function encode9F(movie: VectorMovie): Uint8Array {
  const { width, height, fps, grid, frames } = toPlayMovie(movie);
  const rc = new RangeEncoder();
  const size = (v: number) => (v ? (Math.abs(v) < 4 * grid ? 1 : 2) : 0);
  const q = (shape: PlayShape, i: number) => Math.round(shape.points[i] * grid);
  let driftX = 0,
    driftY = 0;
  const drift = ([x, y]: number[] = [0, 0]) => {
    const changed = x !== driftX || y !== driftY;
    rc.bit(28, changed);
    if (!changed) return;
    rc.int(3500, x - driftX);
    rc.int(3560, y - driftY);
    driftX = x;
    driftY = y;
  };
  let before: PlayShape[] = [],
    palette: string[] = [];
  for (const { cut, palette: colors, shapes } of frames) {
    rc.bit(0, cut);
    if (cut) {
      before = [];
      const fresh = colors.join() !== palette.join();
      rc.bit(1, fresh);
      if (fresh) {
        if (!colors.length || colors.length > 64) throw Error('A palette needs 1 to 64 colours');
        rc.tree(1100, 6, colors.length - 1);
        for (const hex of colors) hexToRgb(hex).forEach((v, i) => rc.tree(1200 + 256 * i, 8, v));
        palette = colors;
      }
    }
    const heirs = new Map(shapes.filter((s) => s.parent).map((s) => [s.parent!, s]));
    const coded: PlayShape[] = [];
    let last = 0;
    for (const old of before) {
      const shape = heirs.get(old);
      const state = !shape ? 2 : shape.points === old.points ? 0 : 1;
      rc.bit(2 + last, state > 0);
      if (state) rc.bit(5, state === 2);
      last = state;
      if (!shape) {
        drift(old.exit);
        continue;
      }
      coded.push(shape);
      if (!state) continue;
      const from = shape.from!,
        kept = new Map(from.map((v, i) => [v, i]));
      let dx = 0,
        dy = 0,
        moved = 0,
        dropped = 0;
      for (let i = 0; i < old.points.length / 2; i++) {
        const k = kept.get(i);
        rc.bit(8 + dropped, k === undefined);
        dropped = Number(k === undefined);
        if (k === undefined) continue;
        let x = q(shape, 2 * k),
          y = q(shape, 2 * k + 1);
        const mx = x - q(old, 2 * i),
          my = y - q(old, 2 * i + 1);
        const still = !dx && !dy;
        const differs = mx !== dx || my !== dy;
        rc.bit(10 + moved * 2 + (still ? 1 : 0), differs);
        if (differs) {
          const explicit = mx !== 0 || my !== 0;
          if (!still) rc.bit(20 + moved, explicit);
          if (explicit) {
            const c = 100 + 60 * size(Math.abs(dx) + Math.abs(dy));
            rc.int(c, mx - dx);
            rc.int(c + 300 + 60 * size(mx - dx), my - dy);
          }
          dx = mx;
          dy = my;
        }
        moved = Number(differs);
        let run = 0;
        for (let j = k + 1; j < from.length && from[j] < 0; j++, run++) {
          rc.bit(24 + Math.min(run, 3), 1);
          const ax = q(shape, 2 * j) - x,
            ay = q(shape, 2 * j + 1) - y;
          rc.int(800, ax);
          rc.int(860 + 60 * size(ax), ay);
          x += ax;
          y += ay;
        }
        rc.bit(24 + Math.min(run, 3), 0);
      }
    }
    const joined = before.length > 0;
    const known = new Set(coded);
    const born = shapes.filter((s) => !known.has(s));
    rc.uint(30, born.length);
    let color = 1;
    for (const shape of born) {
      const n = shape.points.length / 2;
      if (n < 3) throw Error('A shape needs at least three vertices');
      rc.bit(29, shape.color !== color);
      if (shape.color !== color) rc.tree(2068, 6, shape.color);
      color = shape.color;
      if (joined) drift(shape.enter);
      rc.uint(2200, n - 3);
      rc.int(2250, q(shape, 0));
      rc.int(2250, q(shape, 1));
      let dx = 0,
        dy = 0;
      const s = (v: number) => (v ? (v > 0 ? 1 : 2) : 0);
      for (let i = 1; i < n; i++) {
        const c = 2300 + 60 * (s(dx) + 3 * s(dy));
        dx = q(shape, 2 * i) - q(shape, 2 * i - 2);
        dy = q(shape, 2 * i + 1) - q(shape, 2 * i - 1);
        rc.int(c, dx);
        rc.int(c + 540, dy);
      }
    }
    // Continue in the order the decoder will hold them.
    before = [...coded, ...born].sort((a, b) => a.color - b.color);
  }
  const body = rc.finish();
  const out = new Uint8Array(14 + body.length);
  const view = new DataView(out.buffer);
  out.set([...MAGIC].map((c) => c.charCodeAt(0)));
  view.setUint16(4, width, true);
  view.setUint16(6, height, true);
  view.setUint16(8, Math.round(fps * 100), true);
  out[10] = grid;
  view.setUint16(11, frames.length & 65535, true);
  out[13] = frames.length >>> 16;
  out.set(body, 14);
  return out;
}

/** Gives a movie from an earlier format the vertex links that everything else relies on. */
const upgrade = (movie: VectorMovie) => decode9F(encode9F(movie));

/** Decodes any `.9f` file, including those from earlier releases. */
export async function decode9F(bytes: Uint8Array): Promise<VectorMovie> {
  const magic = String.fromCharCode(...bytes.subarray(0, 4));
  if (magic === LEGACY_GZIP) {
    const stream = new Blob([new Uint8Array(bytes.subarray(4))])
      .stream()
      .pipeThrough(new DecompressionStream('gzip'));
    return upgrade(decodeLegacy(new Uint8Array(await new Response(stream).arrayBuffer())));
  }
  if (magic !== MAGIC) return upgrade(decodeLegacy(bytes));
  const { width, height, fps, grid, frames } = player.decode(bytes);
  if (!width || !height || !fps || !frames.length) throw Error('This .9f file is damaged');
  let nextId = 1;
  const ids = new Map<PlayShape, number>();
  return {
    version: 3,
    width,
    height,
    fps,
    quantScale: grid,
    palette: frames[0].palette,
    frames: frames.map(({ cut, palette, shapes }, index): VectorFrame => ({
      index,
      time: index / fps,
      isKeyframe: cut,
      palette,
      contours: shapes.map((shape): Contour => {
        const id = (shape.parent && ids.get(shape.parent)) ?? nextId++;
        ids.set(shape, id);
        const points = [];
        for (let i = 0; i < shape.points.length; i += 2)
          points.push({ x: shape.points[i], y: shape.points[i + 1] });
        const links: Partial<Contour> = {};
        if (shape.from) links.from = shape.from;
        if (shape.enter) links.enter = { x: shape.enter[0], y: shape.enter[1] };
        if (shape.exit) links.exit = { x: shape.exit[0], y: shape.exit[1] };
        return { ...buildContour(points, shape.color), trackId: id, ...links };
      }),
    })),
  };
}

const FLOPPY_BYTES = 880 * 1024;

/** Encodes a movie and compares it with storing one SVG file per frame. */
export function computeCompressionStats(movie: VectorMovie): {
  stats: CompressionStats;
  compressedBinary: Uint8Array;
} {
  const compressedBinary = encode9F(movie);
  let totalContours = 0,
    totalVertices = 0,
    rawSvgBytes = 0,
    carried = 0,
    carriable = 0;
  for (const [i, frame] of movie.frames.entries()) {
    rawSvgBytes += 140;
    for (const c of frame.contours) {
      totalContours++;
      totalVertices += c.points.length;
      // Roughly "L123.4 56.7" per vertex plus the <path> wrapper.
      rawSvgBytes += 48 + c.points.length * 10;
      if (i && !frame.isKeyframe) {
        carriable++;
        if (c.from) carried++;
      }
    }
  }
  const frameCount = movie.frames.length;
  const duration = Math.max(0.05, frameCount / Math.max(1, movie.fps));
  const bytesPerSecond = compressedBinary.length / duration;
  return {
    compressedBinary,
    stats: {
      frameCount,
      sceneCount: movie.frames.filter((f, i) => !i || f.isKeyframe).length,
      totalContours,
      totalVertices,
      avgVerticesPerFrame: totalVertices / Math.max(1, frameCount),
      carriedShare: carriable ? carried / carriable : null,
      rawSvgBytes,
      binaryCompressedBytes: compressedBinary.length,
      bytesPerSecond,
      ratioVsRawSvg: rawSvgBytes / compressedBinary.length,
      amigaFloppySeconds: FLOPPY_BYTES / bytesPerSecond,
    },
  };
}

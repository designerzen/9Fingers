import { describe, expect, it } from 'vitest';
import { blockFlow, evaluateMovieAtFrame } from '../src/engine/continuity';
import { buildContour } from '../src/engine/vectorizer';
import { measure, rasterize } from '../src/engine/quality';
import { fitTriangles } from '../src/engine/triangles';
import { decode9FRaw, encode9FRaw } from '../src/engine/codec';
import { DEFAULT_SETTINGS } from '../src/engine/palettes';
import { runVectorPipeline } from '../src/engine/pipeline';
import { exportStandaloneAnimatedSvg } from '../src/engine/exporters';
import type { VectorMovie } from '../src/engine/types';

function image(fn: (x: number, y: number) => number) {
  const data = new Uint8ClampedArray(32 * 32 * 4);
  for (let y = 0; y < 32; y++)
    for (let x = 0; x < 32; x++) {
      const v = fn(x, y);
      data.set([v, v, v, 255], 4 * (y * 32 + x));
    }
  return { data, width: 32, height: 32 } as ImageData;
}
const square = [
  { x: 0, y: 0 },
  { x: 16, y: 0 },
  { x: 16, y: 16 },
  { x: 0, y: 16 },
];
const colors = ['#000000', '#ffffff'];
const fixture = (reverse = false): VectorMovie => {
  const polygon = [square[2], square[3], square[0], { x: 8, y: 0 }, square[1]];
  const shapes = reverse ? [polygon, square] : [square, polygon];
  return {
    width: 32,
    height: 32,
    version: 1,
    fps: 10,
    quantScale: 1,
    palette: colors,
    frames: shapes.map((pts, index) => ({
      index,
      time: index / 10,
      isKeyframe: !index,
      contours: [{ ...buildContour(pts, 1), trackId: 1 }],
    })),
  };
};

describe('source fidelity', () => {
  it('keeps nested holes and quantifies only static pixel changes', () => {
    const hole = square.map((p) => ({ x: 4 + p.x / 2, y: 4 + p.y / 2 })).reverse();
    const labels = rasterize([buildContour(square, 1), buildContour(hole, 1)], 32, 32);
    const source = image((x, y) =>
      x < 16 && y < 16 && !(x >= 4 && x < 12 && y >= 4 && y < 12) ? 255 : 0,
    ).data;
    const m = measure(source, labels, colors, 32, { source, labels: new Uint8Array(1024) });
    expect(m.rmse).toBe(0);
    expect(m.edgeRecall).toBe(1);
    expect(m.flicker).toBe(192 / 1024);
  });
  it('round trips all six palette bits alongside hole and delta flags', () => {
    const movie = fixture();
    movie.palette = Array.from({ length: 64 }, (_, i) => '#' + i.toString(16).padStart(6, '0'));
    for (const f of movie.frames) f.contours = [{ ...buildContour([...square].reverse(), 63), trackId: 1 }];
    const restored = decode9FRaw(encode9FRaw(movie));
    expect(restored.palette).toEqual(movie.palette);
    expect(restored.frames[1].contours[0]).toMatchObject({
      isHole: true,
      colorIndex: 63,
      points: [...square].reverse(),
    });
  });
  it('aligns growing and shrinking polygons symmetrically and preserves the exact keyframe', async () => {
    const movie = fixture();
    const a = evaluateMovieAtFrame(movie, 0.5, true)[0].points;
    const b = evaluateMovieAtFrame(fixture(true), 0.5, true)[0].points;
    expect(evaluateMovieAtFrame(movie, 0, true)[0].points).toEqual(square);
    expect(a).toHaveLength(5);
    expect(Math.max(...a.map((p) => p.x)) - Math.min(...a.map((p) => p.x))).toBeGreaterThan(13);
    expect(Math.max(...b.map((p) => p.x)) - Math.min(...b.map((p) => p.x))).toBeGreaterThan(13);
    const svg = await exportStandaloneAnimatedSvg(movie);
    const script = svg.split('<![CDATA[')[1].split(']]>')[0];
    expect(() => new Function(script)).not.toThrow();
  });
  it('restores changed vertex counts and stationary tracks in V2', () => {
    const movie = fixture();
    movie.version = 2;
    movie.frames[1].contours[0].points = [square[0], { x: 8, y: 0 }, ...square.slice(1)];
    movie.frames.push({ ...movie.frames[1], index: 2 });
    const decoded = decode9FRaw(encode9FRaw(movie));
    expect(decoded.version).toBe(2);
    expect(decoded.frames.map((f) => f.contours[0].points)).toEqual(
      movie.frames.map((f) => f.contours[0].points),
    );
  });
  it('predicts a four pixel translation', () => {
    const pattern = (x: number, y: number) => (x * 73 + y * 53 + x * y * 7) & 255;
    const flow = blockFlow(
      image(pattern),
      image((x, y) => pattern(x - 4, y)),
    );
    expect(flow({ x: 12, y: 12 })).toEqual({ x: 4, y: 0 });
  });
  it('recovers a diagonal boundary with one triangle', async () => {
    const frame = image((x, y) => (x < y ? 255 : 0));
    const fitted = await fitTriangles(frame, colors, 2, 100);
    expect(fitted).toHaveLength(1);
    expect(measure(frame.data, rasterize(fitted, 32, 32), colors, 32).rmse).toBe(0);
  });
  it('keeps a small contrasting island when refinement pays for it', async () => {
    const frame = image((x, y) => (x >= 12 && x < 15 && y >= 12 && y < 15 ? 255 : 0));
    const input = [{ imageData: frame, index: 0, time: 0 }];
    const settings = { ...DEFAULT_SETTINGS, width: 32, height: 32, bands: 2, preBlur: 0, minArea: 14 };
    const base = await runVectorPipeline(input, { ...settings, refinement: 0 });
    const fine = await runVectorPipeline(input, { ...settings, refinement: 2 });
    expect(base.stats.totalContours).toBe(0);
    expect(fine.stats.totalContours).toBe(1);
  });
  it('reduces encoded size for a tight budget and keeps visible geometry', async () => {
    const frame = image((x, y) => (x < 8 || (x % 6 < 4 && y % 6 < 4) ? 255 : 0));
    const input = [{ imageData: frame, index: 0, time: 0 }];
    const settings = { ...DEFAULT_SETTINGS, width: 32, height: 32, bands: 2, preBlur: 0, minArea: 4 };
    const base = await runVectorPipeline(input, settings);
    const small = await runVectorPipeline(input, { ...settings, targetKB: 0.07 });
    expect(small.compressedBinary.length).toBeLessThan(base.compressedBinary.length);
    expect(small.stats.totalContours).toBeGreaterThan(0);
  });
});

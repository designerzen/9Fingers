import { describe, expect, it } from 'vitest';
import { encode9F, decode9F } from '../src/engine/codec';
import { motionField } from '../src/engine/motion';
import { runVectorPipeline } from '../src/engine/pipeline';
import { measure, rasterize } from '../src/engine/quality';
import { fitTriangles } from '../src/engine/triangles';
import { buildContour } from '../src/engine/vectorizer';
import type { PipelineSettings } from '../src/engine/types';
import { box, clip, grey, image, points, settings, type Pixel } from './helpers';

const colors = ['#000000', '#ffffff'];
const small = (extra: Partial<PipelineSettings>) => settings(32, 32, { bands: 2, preBlur: 0, ...extra });

describe('source fidelity', () => {
  it('keeps nested holes and counts flicker only where the source stands still', () => {
    const labels = rasterize(
      [buildContour(box(0, 0, 16), 1), buildContour(box(4, 4, 8).reverse(), 1)],
      32,
      32,
    );
    const source = image(32, 32, (x, y) =>
      grey(x < 16 && y < 16 && !(x >= 4 && x < 12 && y >= 4 && y < 12) ? 255 : 0),
    ).data;
    const m = measure(source, labels, colors, 32, { source, labels: new Uint8Array(1024) });
    expect(m).toMatchObject({ rmse: 0, edgeRecall: 1, flicker: 192 / 1024 });
  });

  it('finds a six pixel pan', () => {
    // Bends that never repeat, so only one shift fits.
    const texture: Pixel = (x, y) =>
      grey(128 + 60 * Math.sin((x * x) / 300 + y * 0.12) + 50 * Math.cos((y * y) / 250 - x * 0.09));
    const flow = motionField(
      image(96, 96, texture),
      image(96, 96, (x, y) => texture(x - 6, y)),
    );
    const d = flow({ x: 48, y: 48 });
    expect(Math.abs(d.x - 6)).toBeLessThan(1);
    expect(Math.abs(d.y)).toBeLessThan(1);
  });

  it('fits a diagonal edge with one triangle', async () => {
    const frame = image(32, 32, (x, y) => grey(x < y ? 255 : 0));
    const fitted = await fitTriangles(frame, colors, 2, 100);
    expect(fitted).toHaveLength(1);
    expect(measure(frame.data, rasterize(fitted, 32, 32), colors, 32).rmse).toBe(0);
  });

  it('round trips triangle movies and keeps still tiles', async () => {
    const pixel: Pixel = (x, y) => grey(x < y ? 255 : 0);
    const out = await runVectorPipeline(clip(32, 32, pixel, pixel), small({ engine: 'triangles' }));
    expect(out.stats.carriedShare).toBe(1);
    expect(points(await decode9F(encode9F(out.movie)))).toEqual(points(out.movie));
  });

  it('keeps a small faint detail only when refinement pays for it', async () => {
    const frame = clip(32, 32, (x, y) => grey(x >= 12 && x < 15 && y >= 12 && y < 15 ? 40 : x < 6 ? 255 : 0));
    const plain = await runVectorPipeline(frame, small({ bands: 3, minArea: 60, refinement: 0 }));
    const fine = await runVectorPipeline(frame, small({ bands: 3, minArea: 60, refinement: 3 }));
    expect(plain.stats.totalContours).toBe(1);
    expect(fine.stats.totalContours).toBe(2);
  });

  it('meets a size target and keeps something visible', async () => {
    const frame = clip(32, 32, (x, y) => grey(x < 8 || (x % 6 < 4 && y % 6 < 4) ? 255 : 0));
    const free = await runVectorPipeline(frame, small({ minArea: 4 }));
    const targetKB = (free.compressedBinary.length * 0.6) / 1024;
    const tight = await runVectorPipeline(frame, small({ minArea: 4, targetKB }));
    expect(tight.compressedBinary.length).toBeLessThanOrEqual(targetKB * 1024);
    expect(tight.stats.totalContours).toBeGreaterThan(0);
  });

  it('stops when asked', async () => {
    const controller = new AbortController();
    controller.abort();
    const frames = clip(32, 32, (x) => grey(x * 8));
    await expect(runVectorPipeline(frames, small({}), undefined, controller.signal)).rejects.toThrow(
      /abort/i,
    );
  });
});

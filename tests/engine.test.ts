import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { computeCompressionStats, decode9F, encode9F } from '../src/engine/codec';
import { evaluateMovieAtFrame, paletteAt } from '../src/engine/continuity';
import {
  exportPureSmilSvg,
  exportSingleFrameSvg,
  exportStandaloneAnimatedSvg,
} from '../src/engine/exporters';
import { runVectorPipeline } from '../src/engine/pipeline';
import { rasterize } from '../src/engine/quality';
import { computeWorkingDimensions } from '../src/engine/videoIngest';
import { signedPolygonArea } from '../src/engine/vectorizer';
import legacy from './fixtures/legacy.json';
import { box, clip, grey, movie, points, settings, shape, type Pixel } from './helpers';

const ring =
  (cx: number, cy: number, outer: number, inner: number): Pixel =>
  (x, y) => {
    const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
    return d < outer && d >= inner ? [240, 220, 40] : [20, 30, 60];
  };
const base64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

describe('tracing', () => {
  it('traces a ring as an outline and a hole with opposite winding', async () => {
    const { movie: out } = await runVectorPipeline(clip(64, 64, ring(32, 32, 22, 10)), settings(64, 64));
    const { contours } = out.frames[0];
    expect(contours.map((c) => c.isHole)).toEqual([false, true]);
    expect(signedPolygonArea(contours[0].points)).toBeCloseTo(Math.PI * 22 ** 2, -2);
    expect(signedPolygonArea(contours[1].points)).toBeCloseTo(-Math.PI * 10 ** 2, -2);
    expect(contours[0].points.length).toBeLessThan(30);
  });

  it('keeps the aspect ratio of portrait footage', () => {
    expect(computeWorkingDimensions(720, 1280, 320)).toMatchObject({ width: 180, height: 320 });
  });

  it('separates colours of equal brightness', async () => {
    const pixel: Pixel = (x, y) => (Math.hypot(x - 32, y - 32) < 16 ? [210, 165, 115] : [158, 162, 168]);
    const { segmented } = await runVectorPipeline(clip(64, 64, pixel), settings(64, 64));
    const { labels } = segmented[0];
    expect(labels[2 * 64 + 2]).toBe(0);
    expect(labels[32 * 64 + 32]).toBeGreaterThan(0);
  });

  it('leaves no gap between neighbouring colours', async () => {
    const stripes: Pixel = (x, y) =>
      x + 0.4 * y < 20 ? grey(250) : x + 0.3 * y < 42 ? grey(150) : [200, 40, 40];
    // Black never appears in the picture, so any black pixel is a crack.
    const { movie: out } = await runVectorPipeline(clip(64, 64, stripes), settings(64, 64));
    const shown = rasterize(
      out.frames[0].contours.map((c) => ({
        ...c,
        points: c.points.map((p) => ({ x: p.x * 4, y: p.y * 4 })),
      })),
      256,
      256,
    );
    const { palette } = out;
    const dark = shown.filter((k) => palette[k] === '#000000');
    expect(palette).toHaveLength(3);
    expect(dark).toHaveLength(0);
    for (const [x, y] of [
      [10, 10],
      [120, 128],
      [240, 200],
    ]) {
      const [r, g, b] = stripes(x / 4, y / 4);
      const hex = palette[shown[y * 256 + x]];
      expect(parseInt(hex.slice(1, 3), 16)).toBeCloseTo(r, -1.3);
      expect(parseInt(hex.slice(3, 5), 16)).toBeCloseTo(g, -1.3);
      expect(parseInt(hex.slice(5, 7), 16)).toBeCloseTo(b, -1.3);
    }
  });
});

describe('continuity', () => {
  it('keeps the identity of a moving shape and moves it smoothly in between', async () => {
    const frames = [0, 1, 2, 3].map((i) => ring(40 + i * 6, 64, 22, 0));
    const { movie: out, stats } = await runVectorPipeline(clip(128, 128, ...frames), settings(128, 128));
    expect(new Set(out.frames.map((f) => f.contours[0].trackId)).size).toBe(1);
    expect(stats.carriedShare).toBe(1);
    const middle = (at: number) => {
      const xs = evaluateMovieAtFrame(out, at, true)[0].points.map((p) => p.x);
      return (Math.min(...xs) + Math.max(...xs)) / 2;
    };
    expect(middle(0)).toBeCloseTo(40, 0);
    expect(Math.abs(middle(1.5) - 49)).toBeLessThan(1);
    expect(middle(3)).toBeCloseTo(58, 0);
  });

  it('never carries a shape on a single vertex, which would collapse in between', async () => {
    // Blobs that wobble hard enough to lose most of their old vertices.
    const wobble =
      (f: number): Pixel =>
      (x, y) => {
        const v =
          Math.sin(x * 0.31 + f * 1.1) + Math.sin(y * 0.27 - f * 0.9) + Math.sin((x + y) * 0.17 + f * 1.7);
        return grey(v > 0.9 ? 250 : v > 0 ? 150 : 40);
      };
    const frames = clip(96, 96, ...Array.from({ length: 24 }, (_, f) => wobble(f)));
    const { movie: out } = await runVectorPipeline(frames, settings(96, 96, { minArea: 6 }));
    const survivors = out.frames
      .flatMap((f) => f.contours)
      .flatMap((c) => (c.from ? [c.from.filter((v) => v >= 0).length] : []));
    expect(survivors.length).toBeGreaterThan(20);
    expect(Math.min(...survivors)).toBeGreaterThan(1);
  });

  it('costs almost nothing while the picture stands still', async () => {
    const frame = ring(32, 32, 20, 8);
    const one = await runVectorPipeline(clip(64, 64, frame), settings(64, 64));
    const many = await runVectorPipeline(clip(64, 64, ...Array(40).fill(frame)), settings(64, 64));
    expect(many.compressedBinary.length - one.compressedBinary.length).toBeLessThan(12);
  });

  it('gives each scene its own palette and never blends across the cut', async () => {
    const a: Pixel = (x) => (x < 32 ? [250, 40, 40] : [30, 10, 10]);
    const b: Pixel = (_, y) => (y < 32 ? [40, 90, 250] : [230, 250, 230]);
    const { movie: out, scenes } = await runVectorPipeline(clip(64, 64, a, a, a, b, b, b), settings(64, 64));
    expect(scenes.map((s) => s.start)).toEqual([0, 3]);
    expect(out.frames.map((f) => f.isKeyframe)).toEqual([true, false, false, true, false, false]);
    expect(paletteAt(out, 0)).not.toEqual(paletteAt(out, 3));
    expect(evaluateMovieAtFrame(out, 2.7, true)).toEqual(evaluateMovieAtFrame(out, 2, true));
    expect((await decode9F(encode9F(out))).frames.map((f) => f.palette)).toEqual(
      out.frames.map((f) => f.palette),
    );
  });

  it('holds the last frame at the loop point', () => {
    const m = movie([[shape(box(0, 0, 8))], [shape(box(4, 0, 8))]]);
    expect(evaluateMovieAtFrame(m, 1.9, true)).toEqual(evaluateMovieAtFrame(m, 1, true));
  });

  it('grows new vertices out of the edge they appear on', () => {
    const peak = [
      { x: 0, y: 8 },
      { x: 8, y: 0 },
      { x: 16, y: 8 },
      { x: 16, y: 16 },
      { x: 0, y: 16 },
    ];
    const flat = box(0, 8, 16, 8);
    const grow = movie([[shape(flat)], [shape(peak, 1, { from: [0, -1, 1, 2, 3] })]]);
    const sink = movie([[shape(peak)], [shape(flat, 1, { from: [0, 2, 3, 4] })]]);
    for (const m of [grow, sink]) {
      const [{ points: mid }] = evaluateMovieAtFrame(m, 0.5, true);
      expect(mid).toHaveLength(5);
      expect(mid[1]).toEqual({ x: 8, y: 4 });
    }
  });
});

describe('.9f codec', () => {
  it('restores a traced movie exactly', async () => {
    const frames = Array.from({ length: 16 }, (_, i) =>
      ring(60 + Math.sin(i * 0.4) * 20, 50 + Math.cos(i * 0.4) * 10, 24 - (i % 5), i % 7 < 4 ? 8 : 0),
    );
    const {
      movie: out,
      compressedBinary,
      stats,
    } = await runVectorPipeline(clip(120, 100, ...frames), settings(120, 100));
    const back = await decode9F(compressedBinary);
    expect(back).toMatchObject({ version: 3, width: 120, height: 100, fps: 12, quantScale: out.quantScale });
    expect(points(back)).toEqual(points(out));
    for (const at of [0.25, 3.5, 8.75]) {
      expect(evaluateMovieAtFrame(back, at, true)).toEqual(evaluateMovieAtFrame(out, at, true));
    }
    expect(encode9F(back)).toEqual(compressedBinary);
    expect(stats.ratioVsRawSvg).toBeGreaterThan(8);
  });

  it('keeps 64 colours, holes, drift, and shapes that lose and gain vertices', async () => {
    const palette = Array.from({ length: 64 }, (_, i) => '#' + (i * 262_657).toString(16).padStart(6, '0'));
    const star = [
      { x: -2, y: 3 },
      { x: 9, y: 1 },
      { x: 30, y: 4 },
      { x: 34, y: 28 },
      { x: 5, y: 33 },
    ];
    const m = movie(
      [
        [shape(star), shape(box(4, 4, 8).reverse(), 1, { trackId: 2, exit: { x: 3, y: -2 } })],
        [
          shape([star[0], { x: 5, y: 5 }, star[2], { x: 33, y: 9 }, star[4]], 1, { from: [0, -1, 2, -1, 4] }),
          shape(box(10, 10, 6), 63, { trackId: 3, enter: { x: -4, y: 7 } }),
        ],
        [shape(box(11, 9, 6), 63, { trackId: 3, from: [0, 1, 2, 3] })],
        [],
      ],
      { palette },
    );
    const back = await decode9F(encode9F(m));
    expect(back.palette).toEqual(palette);
    expect(points(back)).toEqual(points(m));
    expect(back.frames[0].contours[1]).toMatchObject({ isHole: true, exit: { x: 3, y: -2 } });
    expect(back.frames[1].contours[0].from).toEqual([0, -1, 2, -1, 4]);
    expect(back.frames[1].contours[1]).toMatchObject({ colorIndex: 63, enter: { x: -4, y: 7 } });
    expect(back.frames[2].contours[0].trackId).toBe(back.frames[1].contours[1].trackId);
  });

  it('reopens a busy picture that stands still', async () => {
    const still = Array.from({ length: 200 }, (_, k) =>
      shape(box(k % 28, Math.floor(k / 7), 3), 1 + (k % 2), { trackId: k + 1 }),
    );
    const m = movie(Array(40).fill(still));
    const back = await decode9F(encode9F(m));
    expect(back.frames).toHaveLength(40);
    expect(points(back)[39]).toEqual(points(back)[0]);
    expect(back.frames[39].contours).toHaveLength(200);
  });

  it.each(['v1', 'v2', 'gz1', 'gz2'] as const)('still opens %s files', async (kind) => {
    const back = await decode9F(base64(legacy[kind]));
    expect(back).toMatchObject({
      width: 32,
      height: 24,
      fps: 12.5,
      palette: ['#102030', '#ff8040', '#00ff00'],
    });
    expect(points(back).map((f) => f.map((c) => c.map((p) => [p.x, p.y])))).toEqual(legacy.points);
  });

  it('rejects damaged files instead of hanging', async () => {
    const good = encode9F(movie([[shape(box(0, 0, 8))], [shape(box(3, 0, 8))]]));
    await expect(decode9F(new Uint8Array(3))).rejects.toThrow();
    await expect(decode9F(good.subarray(0, 12))).rejects.toThrow();
    const noise = Uint8Array.from({ length: 400 }, (_, i) => (i < 14 ? (good[i] ?? 0) : (i * 7919) & 255));
    noise[11] = noise[12] = 255;
    await expect(decode9F(noise)).rejects.toThrow();
  });
});

describe('exports', () => {
  const hole = shape(box(4, 4, 8).reverse(), 1, { trackId: 2 });
  const clipMovie = movie([
    [shape(box(0, 0, 16)), hole],
    [shape([{ x: 0, y: 0 }, { x: 8, y: 1 }, ...box(0, 0, 16).slice(1)], 1, { from: [0, -1, 1, 2, 3] }), hole],
    [shape(box(0, 0, 16), 2, { trackId: 3 })],
  ]);

  it('embeds a player in the standalone SVG that draws what the studio draws', () => {
    const svg = exportStandaloneAnimatedSvg(clipMovie);
    const script = svg.split('<![CDATA[')[1].split(']]>')[0];
    // Just enough DOM to run the script for one frame at a chosen time.
    interface Fake {
      attributes: Record<string, string>;
      children: Fake[];
      setAttribute(k: string, v: string): void;
      appendChild(e: Fake): Fake;
    }
    const element = (): Fake => {
      const attributes: Fake['attributes'] = {};
      const children: Fake[] = [];
      return {
        attributes,
        children,
        setAttribute: (k, v) => void (attributes[k] = v),
        appendChild: (e) => (children.push(e), e),
      };
    };
    const nodes: Record<string, Fake> = { nf: element(), bg: element() };
    let tick = (_: number) => {};
    new Function('document', 'performance', 'requestAnimationFrame', script)(
      { getElementById: (id: string) => nodes[id], createElementNS: element },
      { now: () => 0 },
      (f: typeof tick) => (tick = f),
    );
    const { children } = nodes.nf;
    expect(nodes.bg.attributes.fill).toBe('#000000');
    expect(children[0].attributes).toEqual({
      fill: '#ffffff',
      d: 'M0 0L16 0L16 16L0 16ZM4 12L12 12L12 4L4 4Z',
    });
    tick(50); // Halfway to frame 1.
    expect(children[0].attributes.d).toContain('L8 0.5L16 0');
    tick(200);
    expect(children.map((c) => c.attributes.d)).toEqual(['', 'M0 0L16 0L16 16L0 16Z']);
  });

  it('writes SMIL paths that keep holes and one vertex count throughout', () => {
    const svg = exportPureSmilSvg(clipMovie);
    const animations = [...svg.matchAll(/keyTimes="([^"]+)" values="([^"]+)"/g)].map((m) => [
      m[1].split(';'),
      m[2].split(';'),
    ]);
    expect(animations).toHaveLength(2);
    for (const [times, values] of animations) {
      expect(values).toHaveLength(times.length);
      expect(new Set(values.map((d) => d.replace(/[-\d. ]+/g, ''))).size).toBe(1);
      expect([times[0], times[times.length - 1]]).toEqual(['0', '1']);
      expect(times.map(Number)).toEqual(times.map(Number).sort((a, b) => a - b));
    }
    expect(animations[0][1][0].match(/M/g)).toHaveLength(2);
  });

  it('writes a single frame in painting order', () => {
    const svg = exportSingleFrameSvg(clipMovie, 0);
    expect(svg).toContain('viewBox="0 0 32 32"');
    expect(svg.match(/<path/g)).toHaveLength(1);
  });

  it('reports sizes', () => {
    const { stats, compressedBinary } = computeCompressionStats(clipMovie);
    expect(stats).toMatchObject({
      frameCount: 3,
      sceneCount: 1,
      binaryCompressedBytes: compressedBinary.length,
    });
  });
});

describe('Mediabunny integration', () => {
  it('offers MP4, WebM and MOV, and probes a local MP4', async () => {
    const { ALL_FORMATS, BufferSource, Input, MovOutputFormat, Mp4OutputFormat, WebMOutputFormat } =
      await import('mediabunny');
    expect(new Mp4OutputFormat({ fastStart: 'in-memory' }).getSupportedVideoCodecs()).toContain('avc');
    expect(new WebMOutputFormat().getSupportedVideoCodecs()).toContain('vp9');
    expect(new MovOutputFormat({ fastStart: 'in-memory' }).fileExtension).toBe('.mov');

    const sample = path.resolve(process.cwd(), 'input/test.mp4');
    if (!fs.existsSync(sample)) return;
    const input = new Input({ source: new BufferSource(fs.readFileSync(sample)), formats: ALL_FORMATS });
    try {
      const track = await input.getPrimaryVideoTrack();
      expect(track!.displayWidth).toBeGreaterThan(0);
      expect(track!.displayHeight).toBeGreaterThan(0);
      expect(await input.computeDuration([track!])).toBeGreaterThan(0);
    } finally {
      input.dispose();
    }
  });
});

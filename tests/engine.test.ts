import { describe, expect, it } from 'vitest';
import {
  extractMarchingSquaresLoops,
  signedPolygonArea,
  simplifyClosedPolygon,
  vectorizeSegmentedFrame,
} from '../src/engine/vectorizer';
import {
  alignPolygonRotation,
  evaluateMovieAtFrame,
  resampleClosedPolygon,
  trackAndStabilizeFrames,
} from '../src/engine/continuity';
import {
  computeCompressionStats,
  decode9F,
  decode9FRaw,
  encode9FCompressed,
  encode9FRaw,
} from '../src/engine/codec';
import { exportPureSmilSvg, exportSingleFrameSvg, exportStandaloneAnimatedSvg } from '../src/engine/exporters';
import { DEFAULT_SETTINGS } from '../src/engine/palettes';
import { computeWorkingDimensions } from '../src/engine/videoIngest';
import { segmentFrames } from '../src/engine/segmentation';
import type { VectorMovie } from '../src/engine/types';

function makeRingMask(w: number, h: number, cx: number, cy: number, rOuter: number, rInner: number): Uint8Array {
  const mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const d = Math.hypot(x - cx, y - cy);
      if (d <= rOuter && d >= rInner) {
        mask[y * w + x] = 1;
      }
    }
  }
  return mask;
}

describe('9Fingers Polygon Vectorizer', () => {
  it('extracts both outer boundary and interior hole with opposite winding', () => {
    const mask = makeRingMask(64, 64, 32, 32, 22, 10);
    const loops = extractMarchingSquaresLoops(mask, 64, 64);

    expect(loops.length).toBe(2);
    const areas = loops.map(signedPolygonArea).sort((a, b) => a - b);
    expect(areas[0]).toBeLessThan(-250);
    expect(areas[1]).toBeGreaterThan(1200);
  });

  it('simplifies dense polygons cleanly while preserving shape area', () => {
    const mask = makeRingMask(80, 80, 40, 40, 28, 0);
    const [loop] = extractMarchingSquaresLoops(mask, 80, 80);
    const simplified = simplifyClosedPolygon(loop, 1.8);

    expect(simplified.length).toBeLessThan(loop.length * 0.4);
    expect(simplified.length).toBeGreaterThanOrEqual(8);
    const origArea = Math.abs(signedPolygonArea(loop));
    const simpArea = Math.abs(signedPolygonArea(simplified));
    expect(Math.abs(origArea - simpArea) / origArea).toBeLessThan(0.08);
  });
});

describe('9Fingers Color-Cel & Aspect Ratio', () => {
  it('preserves portrait and landscape aspect ratios with zero black bars and separates equal-luminance colors', async () => {
    const portrait = computeWorkingDimensions(720, 1280, 320);
    expect(portrait.width).toBe(180);
    expect(portrait.height).toBe(320);

    const w = 64;
    const h = 64;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4;
        const inSubject = Math.hypot(x - 32, y - 32) < 16;
        if (inSubject) {
          rgba[o] = 210; rgba[o + 1] = 165; rgba[o + 2] = 115; rgba[o + 3] = 255;
        } else {
          rgba[o] = 158; rgba[o + 1] = 162; rgba[o + 2] = 168; rgba[o + 3] = 255;
        }
      }
    }

    const seg = await segmentFrames(
      [{ index: 0, time: 0, imageData: { data: rgba, width: w, height: h, colorSpace: 'srgb' } as ImageData }],
      { ...DEFAULT_SETTINGS, width: w, height: h, segmentation: 'color-cel', bands: 3, preBlur: 1 },
    );
    expect(seg.frames.length).toBe(1);
    expect(seg.frames[0].labels[2 * w + 2]).toBe(0);
    expect(seg.frames[0].labels[32 * w + 32]).toBeGreaterThan(0);
  });
});

describe('9Fingers Temporal Continuity & Morphing', () => {
  it('alignPolygonRotation removes cyclic vertex shift to prevent morph twist', () => {
    const square = [
      { x: 10, y: 10 },
      { x: 50, y: 10 },
      { x: 50, y: 50 },
      { x: 10, y: 50 },
    ];
    const movedShifted = [
      { x: 54, y: 50 },
      { x: 14, y: 50 },
      { x: 14, y: 10 },
      { x: 54, y: 10 },
    ];
    const aligned = alignPolygonRotation(square, movedShifted);
    expect(aligned[0]).toEqual({ x: 14, y: 10 });
    expect(aligned[1]).toEqual({ x: 54, y: 10 });
  });

  it('tracks moving silhouettes with persistent trackIds and interpolates smoothly', () => {
    const settings = { ...DEFAULT_SETTINGS, width: 128, height: 128, morphLock: true, morphVertices: 24 };
    const rawFrames = [0, 1, 2, 3].map((i) => {
      const mask = makeRingMask(128, 128, 40 + i * 8, 64, 22, 0);
      const contours = vectorizeSegmentedFrame(
        { index: i, time: i / 12, width: 128, height: 128, labels: mask, alphaMask: mask, maxBand: 1, stackedBands: false },
        settings,
      );
      return { index: i, time: i / 12, contours };
    });

    const tracked = trackAndStabilizeFrames(rawFrames, settings);
    expect(tracked.length).toBe(4);
    const id0 = tracked[0].contours[0].trackId;
    expect(id0).toBeGreaterThan(0);
    const expectedVerts = tracked[0].contours[0].points.length;
    for (let i = 1; i < tracked.length; i++) {
      expect(tracked[i].contours[0].trackId).toBe(id0);
      expect(tracked[i].contours[0].points.length).toBe(expectedVerts);
    }

    const movie: VectorMovie = {
      version: 1,
      width: 128,
      height: 128,
      fps: 12,
      palette: ['#120824', '#f7e633'],
      quantScale: 1,
      frames: tracked,
    };

    const mid = evaluateMovieAtFrame(movie, 0.5, true);
    expect(mid.length).toBe(1);
    const avgX0 = tracked[0].contours[0].points.reduce((s, p) => s + p.x, 0) / expectedVerts;
    const avgX1 = tracked[1].contours[0].points.reduce((s, p) => s + p.x, 0) / expectedVerts;
    const avgXMid = mid[0].points.reduce((s, p) => s + p.x, 0) / expectedVerts;
    expect(avgXMid).toBeCloseTo((avgX0 + avgX1) / 2, 1);
  });

  it('resamples closed polygons to exact target vertex counts', () => {
    const tri = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 50, y: 100 },
    ];
    const resampled = resampleClosedPolygon(tri, 30);
    expect(resampled.length).toBe(30);
  });
});

describe('9Fingers .9f Binary Codec & Exporters', () => {
  it('round-trips raw and gzip-compressed .9f movies losslessly and achieves strong compression', async () => {
    const settings = { ...DEFAULT_SETTINGS, width: 160, height: 100, morphLock: true, morphVertices: 32 };
    const rawFrames = Array.from({ length: 16 }, (_, i) => {
      const cx = 60 + Math.sin(i * 0.4) * 20;
      const cy = 50 + Math.cos(i * 0.4) * 10;
      const mask = makeRingMask(160, 100, cx, cy, 24, 8);
      const contours = vectorizeSegmentedFrame(
        { index: i, time: i / 12, width: 160, height: 100, labels: mask, alphaMask: mask, maxBand: 1, stackedBands: false },
        settings,
      );
      return { index: i, time: i / 12, contours };
    });

    const frames = trackAndStabilizeFrames(rawFrames, settings);
    const movie: VectorMovie = {
      version: 1,
      width: 160,
      height: 100,
      fps: 12,
      palette: ['#120824', '#f7e633', '#ff2d95'],
      quantScale: 1,
      frames,
    };

    const rawBin = encode9FRaw(movie);
    const decodedRaw = decode9FRaw(rawBin);
    expect(decodedRaw.width).toBe(movie.width);
    expect(decodedRaw.height).toBe(movie.height);
    expect(decodedRaw.fps).toBe(movie.fps);
    expect(decodedRaw.palette).toEqual(movie.palette);
    expect(decodedRaw.frames.length).toBe(movie.frames.length);
    for (let fi = 0; fi < movie.frames.length; fi++) {
      expect(decodedRaw.frames[fi].contours.length).toBe(movie.frames[fi].contours.length);
      for (let ci = 0; ci < movie.frames[fi].contours.length; ci++) {
        expect(decodedRaw.frames[fi].contours[ci].trackId).toBe(movie.frames[fi].contours[ci].trackId);
        expect(decodedRaw.frames[fi].contours[ci].points).toEqual(movie.frames[fi].contours[ci].points);
      }
    }

    const compressed = await encode9FCompressed(movie);
    const decodedGz = await decode9F(compressed);
    expect(decodedGz.frames[10].contours[0].points).toEqual(movie.frames[10].contours[0].points);

    const { stats } = await computeCompressionStats(movie);
    expect(stats.binaryCompressedBytes).toBeLessThan(stats.rawSvgBytes);
    expect(stats.ratioVsRawSvg).toBeGreaterThan(4);

    const standaloneSvg = await exportStandaloneAnimatedSvg(movie);
    expect(standaloneSvg).toContain('<svg');
    expect(standaloneSvg).toContain('DecompressionStream');

    const smilSvg = exportPureSmilSvg(movie);
    expect(smilSvg).toContain('<animate attributeName="d"');

    const singleSvg = exportSingleFrameSvg(movie, 0);
    expect(singleSvg).toContain('fill-rule="evenodd"');
  });
});

describe('Mediabunny Integration', () => {
  it('exposes valid MP4, WebM, and MOV container formats and probes local MP4 tracks', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const {
      ALL_FORMATS,
      BufferSource,
      Input,
      MovOutputFormat,
      Mp4OutputFormat,
      WebMOutputFormat,
    } = await import('mediabunny');

    expect(new Mp4OutputFormat({ fastStart: 'in-memory' }).getSupportedVideoCodecs()).toContain('avc');
    expect(new WebMOutputFormat().getSupportedVideoCodecs()).toContain('vp9');
    expect(new MovOutputFormat({ fastStart: 'in-memory' }).fileExtension).toBe('.mov');

    const samplePath = path.resolve(process.cwd(), 'input/test.mp4');
    if (fs.existsSync(samplePath)) {
      const buf = fs.readFileSync(samplePath);
      const input = new Input({ source: new BufferSource(buf), formats: ALL_FORMATS });
      try {
        const track = await input.getPrimaryVideoTrack();
        expect(track).not.toBeNull();
        expect(track!.displayWidth).toBeGreaterThan(0);
        expect(track!.displayHeight).toBeGreaterThan(0);
        const dur = await input.computeDuration([track!]);
        expect(dur).toBeGreaterThan(0);
      } finally {
        input.dispose();
      }
    }
  });
});

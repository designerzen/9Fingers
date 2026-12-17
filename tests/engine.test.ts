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
    // Hole has negative area, outer contour has positive area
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

describe('9Fingers Temporal Continuity & Morphing', () => {
  it('alignPolygonRotation removes cyclic vertex shift to prevent morph twist', () => {
    const square = [
      { x: 10, y: 10 },
      { x: 50, y: 10 },
      { x: 50, y: 50 },
      { x: 10, y: 50 },
    ];
    // Shifted by 2 vertices and translated slightly right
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
        { index: i, time: i / 12, width: 128, height: 128, labels: mask, alphaMask: mask, maxBand: 1 },
        settings,
      );
      return { index: i, time: i / 12, contours };
    });

    const tracked = trackAndStabilizeFrames(rawFrames, settings);
    expect(tracked.length).toBe(4);
    const id0 = tracked[0].contours[0].trackId;
    expect(id0).toBeGreaterThan(0);
    // Same trackId should persist across all 4 frames!
    for (let i = 1; i < tracked.length; i++) {
      expect(tracked[i].contours[0].trackId).toBe(id0);
      expect(tracked[i].contours[0].points.length).toBe(24);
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
    const avgX0 = tracked[0].contours[0].points.reduce((s, p) => s + p.x, 0) / 24;
    const avgX1 = tracked[1].contours[0].points.reduce((s, p) => s + p.x, 0) / 24;
    const avgXMid = mid[0].points.reduce((s, p) => s + p.x, 0) / 24;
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
        { index: i, time: i / 12, width: 160, height: 100, labels: mask, alphaMask: mask, maxBand: 1 },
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

    // Exporters produce valid SVG documents
    const standaloneSvg = await exportStandaloneAnimatedSvg(movie);
    expect(standaloneSvg).toContain('<svg');
    expect(standaloneSvg).toContain('DecompressionStream');

    const smilSvg = exportPureSmilSvg(movie);
    expect(smilSvg).toContain('<animate attributeName="d"');

    const singleSvg = exportSingleFrameSvg(movie, 0);
    expect(singleSvg).toContain('fill-rule="evenodd"');
  });
});

import type {
  CompressionStats,
  ExtractedFrame,
  PipelineSettings,
  ProgressCallback,
  VectorMovie,
} from './types';
import { expandPaletteColors, getPalettePreset } from './palettes';
import { segmentFrames, type SegmentedFrame } from './segmentation';
import { refine } from './quality';
import { fitTriangles } from './triangles';
import { trackAndStabilizeFrames } from './continuity';
import { computeCompressionStats } from './codec';

export interface PipelineOutput {
  movie: VectorMovie;
  segmented: SegmentedFrame[];
  /** True source colors learned from the video (preserved so palette switching stays instant). */
  sourcePalette: string[];
  stats: CompressionStats;
  compressedBinary: Uint8Array;
  elapsedMs: number;
}

/**
 * Maps a learned `sourcePalette` to either itself ('source-auto') or a stylized
 * Amiga / demoscene palette by ranking colors monotonically from dark -> bright.
 */
export function resolveMoviePalette(sourcePalette: string[], paletteId: string): string[] {
  const preset = getPalettePreset(paletteId);
  if (preset.useSourceColors) {
    return sourcePalette.slice();
  }
  const count = sourcePalette.length;
  if (count <= 2) {
    // Pure silhouette: background = darkest, foreground = boldest accent
    const accent = preset.colors[Math.min(preset.colors.length - 1, Math.max(1, preset.colors.length - 2))];
    return [preset.colors[0], accent];
  }

  // Rank sourcePalette entries by perceived luminance and map to expanded stylized ramp!
  const ramp = expandPaletteColors(preset.colors, count);
  const lumas = sourcePalette.map((hex, idx) => {
    const n = parseInt(hex.replace('#', ''), 16) || 0;
    const r = (n >> 16) & 255;
    const g = (n >> 8) & 255;
    const b = n & 255;
    return { idx, luma: 0.2126 * r + 0.7152 * g + 0.0722 * b };
  });
  lumas.sort((a, b) => a.luma - b.luma);

  const mapped = new Array<string>(count);
  for (let rank = 0; rank < count; rank++) {
    mapped[lumas[rank].idx] = ramp[rank];
  }
  return mapped;
}

/**
 * Runs the full 9Fingers 2026 pipeline on extracted frames:
 *   Frames -> Segmentation (RGB Bilateral + K-Means++ / WebGPU AI / Luma / Cel)
 *          -> Marching Squares Polygons -> Temporal Tracking & Alignment
 *          -> .9f Binary Compression + Telemetry
 */
export async function runVectorPipeline(
  extracted: ExtractedFrame[],
  settings: PipelineSettings,
  onProgress?: ProgressCallback,
  signal?: AbortSignal,
): Promise<PipelineOutput> {
  const t0 = performance.now();

  // 1. Segment frames & learn global source palette
  const { frames: segmented, sourcePalette } = await segmentFrames(extracted, settings, onProgress, signal);

  const palette = resolveMoviePalette(sourcePalette, settings.paletteId);
  const budget = (settings.targetKB ?? 0) * 1024;
  async function attempt(level: number) {
    const options = {
      ...settings,
      refinement: level ? 0 : settings.refinement,
      simplifyEpsilon: settings.simplifyEpsilon * 1.55 ** level,
      minArea: settings.minArea * 3 ** level,
    };
    const raw = [];
    for (const [i, seg] of segmented.entries()) {
      signal?.throwIfAborted();
      const image = extracted[i].imageData;
      const contours =
        settings.engine === 'triangles'
          ? await fitTriangles(image, sourcePalette, settings.refinement ?? 1, 12000 * 5 ** level)
          : refine(seg, options, image.data, sourcePalette);
      raw.push({ index: seg.index, time: seg.time, contours });
      onProgress?.(
        level ? 'Fitting size target' : 'Fitting polygons',
        (i + 1) / segmented.length,
        'Frame ' + (i + 1) + ' / ' + segmented.length,
      );
      if (typeof window !== 'undefined' && i % 3 === 0)
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
    signal?.throwIfAborted();
    onProgress?.('Tracking motion', 0.9);
    const frames = trackAndStabilizeFrames(raw, options, extracted);
    const movie: VectorMovie = {
      version: 2,
      width: settings.width,
      height: settings.height,
      fps: settings.fps,
      palette,
      quantScale: 1,
      frames,
    };
    return { movie, ...(await computeCompressionStats(movie)) };
  }
  let result = await attempt(0);
  const hadShapes = result.stats.totalContours > 0;
  for (let level = 1; budget && result.compressedBinary.length > budget && level <= 5; level++) {
    const next = await attempt(level);
    if (hadShapes && !next.stats.totalContours) break;
    if (next.compressedBinary.length < result.compressedBinary.length) result = next;
  }
  const { movie, stats, compressedBinary } = result;
  const elapsedMs = performance.now() - t0;

  onProgress?.('Done', 1, `${Math.round(elapsedMs)} ms`);

  return {
    movie,
    segmented,
    sourcePalette,
    stats,
    compressedBinary,
    elapsedMs,
  };
}

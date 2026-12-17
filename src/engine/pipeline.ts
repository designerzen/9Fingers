import type {
  CompressionStats,
  ExtractedFrame,
  PipelineSettings,
  ProgressCallback,
  VectorMovie,
} from './types';
import { expandPaletteColors, getPalettePreset } from './palettes';
import { segmentFrames, type SegmentedFrame } from './segmentation';
import { vectorizeSegmentedFrame } from './vectorizer';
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

  // 2. Vectorize each segmented frame into clean polygons (+ holes)
  const rawVectorFrames = segmented.map((seg, idx) => {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const contours = vectorizeSegmentedFrame(seg, settings);
    onProgress?.('Tracing polygons', (idx + 1) / segmented.length, `Frame ${idx + 1} / ${segmented.length}`);
    return { index: seg.index, time: seg.time, contours };
  });

  // 3. Temporal continuity tracking & vertex alignment
  onProgress?.('Aligning temporal continuity', 0.5, 'Matching contours & vertices across frames…');
  const trackedFrames = trackAndStabilizeFrames(rawVectorFrames, settings);

  // 4. Assemble VectorMovie with resolved palette (true source colors or stylized Amiga ramp)
  const palette = resolveMoviePalette(sourcePalette, settings.paletteId);
  const movie: VectorMovie = {
    version: 1,
    width: settings.width,
    height: settings.height,
    fps: settings.fps,
    palette,
    quantScale: 1,
    frames: trackedFrames,
  };

  // 5. Encode compressed .9f binary & gather telemetry
  onProgress?.('Compressing .9f vector stream', 0.9, 'Delta-encoding + gzip…');
  const { stats, compressedBinary } = await computeCompressionStats(movie);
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

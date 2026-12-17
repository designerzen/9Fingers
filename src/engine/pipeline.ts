import type {
  CompressionStats,
  ExtractedFrame,
  PipelineSettings,
  ProgressCallback,
  VectorMovie,
} from './types';
import { getPalettePreset } from './palettes';
import { segmentFrames, type SegmentedFrame } from './segmentation';
import { vectorizeSegmentedFrame } from './vectorizer';
import { trackAndStabilizeFrames } from './continuity';
import { computeCompressionStats } from './codec';

export interface PipelineOutput {
  movie: VectorMovie;
  segmented: SegmentedFrame[];
  stats: CompressionStats;
  compressedBinary: Uint8Array;
  elapsedMs: number;
}

/**
 * Runs the full 9Fingers 2026 pipeline on extracted frames:
 *   Frames -> Segmentation (WebGPU AI / Luma / Cel / Diff) -> Marching Squares Polygons
 *          -> Temporal Tracking & Morph Alignment -> .9f Binary Compression + Telemetry
 */
export async function runVectorPipeline(
  extracted: ExtractedFrame[],
  settings: PipelineSettings,
  onProgress?: ProgressCallback,
  signal?: AbortSignal,
): Promise<PipelineOutput> {
  const t0 = performance.now();

  // 1. Segment frames (WebGPU AI / Luma / Cel Bands / Diff Key)
  const segmented = await segmentFrames(extracted, settings, onProgress, signal);

  // 2. Vectorize each segmented frame into clean polygons (+ holes)
  const rawVectorFrames = segmented.map((seg, idx) => {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const contours = vectorizeSegmentedFrame(seg, settings);
    onProgress?.('Tracing polygons', (idx + 1) / segmented.length, `Frame ${idx + 1} / ${segmented.length}`);
    return { index: seg.index, time: seg.time, contours };
  });

  // 3. Temporal continuity tracking, cyclic vertex alignment & morph locking
  onProgress?.('Aligning temporal continuity', 0.5, 'Matching contours & vertices across frames…');
  const trackedFrames = trackAndStabilizeFrames(rawVectorFrames, settings);

  // 4. Assemble VectorMovie with selected palette
  const palettePreset = getPalettePreset(settings.paletteId);
  const movie: VectorMovie = {
    version: 1,
    width: settings.width,
    height: settings.height,
    fps: settings.fps,
    palette: palettePreset.colors.slice(),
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
    stats,
    compressedBinary,
    elapsedMs,
  };
}

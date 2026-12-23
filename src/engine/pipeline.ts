import type {
  CompressionStats,
  ExtractedFrame,
  PipelineSettings,
  ProgressCallback,
  VectorFrame,
  VectorMovie,
} from './types';
import { hexToRgb, luminance, rgbToHex } from './color';
import { expandPaletteColors, getPalettePreset } from './palettes';
import { segmentFrames, type Scene, type SegmentationResult, type SegmentedFrame } from './segmentation';
import { NO_PRIOR, mergeRegions } from './regions';
import { followLabels, motionField, type Flow } from './motion';
import { traceRegions } from './vectorizer';
import { rasterize } from './quality';
import { fitTriangles } from './triangles';
import { Tracker } from './continuity';
import { computeCompressionStats } from './codec';

export interface PipelineOutput {
  movie: VectorMovie;
  segmented: SegmentedFrame[];
  /** Colours learned per scene, kept so switching palettes never needs a new trace. */
  scenes: Scene[];
  stats: CompressionStats;
  compressedBinary: Uint8Array;
  elapsedMs: number;
}

/** Maps learned colours to themselves, or by brightness onto a stylised Amiga ramp. */
export function resolveMoviePalette(sourcePalette: string[], paletteId: string): string[] {
  const preset = getPalettePreset(paletteId);
  if (preset.useSourceColors) return sourcePalette.slice();
  const count = sourcePalette.length;
  if (count <= 2) {
    // A silhouette wants the darkest colour behind the boldest accent.
    return [preset.colors[0], preset.colors[Math.max(1, preset.colors.length - 2)]].slice(0, count);
  }
  const ramp = expandPaletteColors(preset.colors, 256);
  const luma = sourcePalette.map((hex) => luminance(hexToRgb(hex)));
  const low = Math.min(...luma),
    span = Math.max(1, Math.max(...luma) - low);
  const order = luma.map((_, i) => i).sort((a, b) => luma[a] - luma[b]);
  const mapped = new Array<string>(count);
  // Rank alone exaggerates tiny differences and brightness alone wastes the
  // ramp when a scene is mostly dark. Average the two.
  order.forEach((i, rank) => {
    const t = (rank / (count - 1) + (luma[i] - low) / span) / 2;
    mapped[i] = ramp[Math.round(255 * t)];
  });
  return mapped;
}

/** Recolours a movie in place, scene by scene. */
export function applyPalette(movie: VectorMovie, scenes: Scene[], paletteId: string) {
  const palettes = scenes.map((s) => resolveMoviePalette(s.palette, paletteId));
  movie.palette = palettes[0] ?? movie.palette;
  // A new array makes cached playback data for the old palette unreachable.
  movie.frames = movie.frames.map((frame, i) => {
    let scene = 0;
    while (scene + 1 < scenes.length && scenes[scene + 1].start <= i) scene++;
    return { ...frame, palette: palettes[scene] ?? movie.palette };
  });
}

const MAX_ATTEMPTS = 7;

/** Footage in, tracked and compressed vector movie out. */
export async function runVectorPipeline(
  extracted: ExtractedFrame[],
  settings: PipelineSettings,
  onProgress?: ProgressCallback,
  signal?: AbortSignal,
): Promise<PipelineOutput> {
  const t0 = performance.now();
  const segmentation = await segmentFrames(extracted, settings, onProgress, signal);
  const { frames: segmented, scenes } = segmentation;
  const starts = new Set(scenes.map((s) => s.start));
  const flows: (Flow | null)[] = [];
  const flowInto = (i: number) =>
    (flows[i] ??= motionField(extracted[i - 1].imageData, extracted[i].imageData));

  /** Traces the whole clip. Each level of `coarse` trades detail for size. */
  async function attempt(coarse: number) {
    const tracker = new Tracker(settings.precision);
    const frames: VectorFrame[] = [];
    let labels: Uint8Array | null = null;
    let scene = -1;
    for (const [i, seg] of segmented.entries()) {
      signal?.throwIfAborted();
      const cut = i === 0 || starts.has(i);
      if (cut) {
        scene++;
        labels = null;
      }
      const previous = cut ? null : frames[i - 1].contours;
      const { palette } = scenes[scene];
      let contours;
      if (settings.engine === 'triangles') {
        const fitted = await fitTriangles(
          extracted[i].imageData,
          palette,
          settings.refinement,
          12000 * 4 ** coarse,
        );
        contours = tracker.adopt(fitted, previous);
      } else {
        labels = simplify(seg, extracted[i], segmentation, palette, labels, settings, coarse);
        const epsilon = settings.simplifyEpsilon * 0.8 ** settings.refinement * 1.45 ** coarse;
        const slack = (band: number) =>
          settings.engine === 'layered' && !segmentation.group?.(band) ? 1.8 * epsilon : epsilon;
        const loops = traceRegions({ ...seg, labels }, seg.edges, slack);
        contours = tracker.frame(loops, previous, cut ? null : flowInto(i));
      }
      frames.push({ index: seg.index, time: seg.time, isKeyframe: cut, contours });
      onProgress?.(
        coarse ? 'Fitting size target' : 'Fitting polygons',
        (i + 1) / segmented.length,
        `Frame ${i + 1} / ${segmented.length}`,
      );
      if (i % 3 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
    }
    const { width, height } = segmented[0] ?? settings;
    const colors = segmentation.trueColor
      ? fitColors(
          frames,
          extracted,
          scenes,
          width,
          height,
          !segmentation.group || settings.engine === 'layered',
        )
      : scenes;
    const movie: VectorMovie = {
      version: 3,
      width,
      height,
      fps: settings.fps,
      palette: colors[0]?.palette ?? ['#000000'],
      quantScale: settings.engine === 'triangles' ? 1 : settings.precision,
      frames,
    };
    applyPalette(movie, colors, settings.paletteId);
    return { movie, scenes: colors, ...computeCompressionStats(movie) };
  }

  let result = await attempt(0);
  const budget = settings.targetKB * 1024;
  if (budget && result.compressedBinary.length > budget) {
    // Search for the finest level that fits. Doubling finds a bracket, halving closes it.
    let fine = 0,
      coarse = Infinity,
      fits: typeof result | null = null;
    for (let tries = 1; tries < MAX_ATTEMPTS && coarse - fine >= 0.2; tries++) {
      const level = coarse < Infinity ? (fine + coarse) / 2 : fine * 2 || 1;
      const next = await attempt(level);
      const empty = !next.stats.totalContours && result.stats.totalContours > 0;
      const size = next.compressedBinary.length;
      if (empty) coarse = level;
      else if (size <= budget) {
        fits = next;
        coarse = level;
      } else {
        if (!fits && size < result.compressedBinary.length) result = next;
        fine = level;
      }
    }
    if (fits) result = fits;
  }
  const elapsedMs = performance.now() - t0;
  onProgress?.('Done', 1, `${Math.round(elapsedMs)} ms`);
  return { ...result, segmented, elapsedMs };
}

/**
 * How strongly a frame's colours vary, from 0.2 to 1. The same absolute error
 * hides far more of the picture in a dim or misty shot than in a bright one.
 */
function contrast(rgb: Uint8Array) {
  const n = rgb.length / 3;
  let spread = 0;
  for (let c = 0; c < 3; c++) {
    let sum = 0,
      squares = 0;
    for (let p = c; p < rgb.length; p += 3) {
      sum += rgb[p];
      squares += rgb[p] ** 2;
    }
    spread += squares / n - (sum / n) ** 2;
  }
  return Math.max(0.2, Math.min(1, spread / (3 * 45 ** 2)));
}

/** Dissolves regions that are not worth their outline at this level of detail. */
function simplify(
  seg: SegmentedFrame,
  { imageData }: ExtractedFrame,
  { trueColor, group }: SegmentationResult,
  palette: string[],
  prior: Uint8Array | null,
  settings: PipelineSettings,
  coarse: number,
) {
  const labels = seg.labels.slice();
  const colors = Float32Array.from(palette.flatMap(hexToRgb));
  const source = new Uint8Array(labels.length * 3);
  for (let p = 0; p < labels.length; p++)
    for (let c = 0; c < 3; c++)
      source[3 * p + c] = trueColor ? imageData.data[4 * p + c] : colors[3 * labels[p] + c];
  const value = trueColor ? contrast(source) : 0.1;
  const price = settings.minArea * 300 * 0.5 ** settings.refinement * value * 3.5 ** coarse;
  const layered = settings.engine === 'layered';
  if (prior && seg.back) prior = followLabels(prior, seg.back, seg.width, seg.height, NO_PRIOR);
  mergeRegions(
    labels,
    source,
    seg.width,
    colors,
    price,
    prior,
    1600 * settings.temporalSmooth,
    layered ? (l) => (group?.(l) ? 0.5 : 4) : undefined,
    group,
  );
  return labels;
}

/** Sets each colour to the average of the pixels it ended up covering, which is the least-error choice. */
function fitColors(
  frames: VectorFrame[],
  extracted: ExtractedFrame[],
  scenes: Scene[],
  width: number,
  height: number,
  background: boolean,
): Scene[] {
  return scenes.map(({ start, palette }, s) => {
    const sums = new Float64Array(palette.length * 4);
    for (let i = start; i < (scenes[s + 1]?.start ?? frames.length); i++) {
      const shown = rasterize(frames[i].contours, width, height);
      const { data } = extracted[i].imageData;
      for (let p = 0; p < shown.length; p++) {
        const o = 4 * shown[p];
        for (let c = 0; c < 3; c++) sums[o + c] += data[4 * p + c];
        sums[o + 3]++;
      }
    }
    return {
      start,
      palette: palette.map((hex, k) => {
        const n = sums[4 * k + 3];
        return n && (k || background)
          ? rgbToHex(sums[4 * k] / n, sums[4 * k + 1] / n, sums[4 * k + 2] / n)
          : hex;
      }),
    };
  });
}

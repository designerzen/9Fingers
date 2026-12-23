/// <reference types="@webgpu/types" />
import type { ExtractedFrame, PipelineSettings, ProgressCallback } from './types';
import { detectScenes, learnPalette, paletteLookup, rgbToHex } from './color';
import { followLabels, motionField, type Flow } from './motion';
import { NO_PRIOR, connectedComponents, smoothLabels } from './regions';
import { colorEdges, fieldEdges, type EdgeLocator } from './vectorizer';

export interface SegmentedFrame {
  index: number;
  time: number;
  width: number;
  height: number;
  /** Palette index per pixel. 0 is the background and is never drawn as a shape. */
  labels: Uint8Array;
  /** Foreground confidence, used to weigh subject against scenery. */
  alphaMask: Uint8Array;
  maxBand: number;
  /** Finds where between two pixels an edge falls. */
  edges: EdgeLocator;
  /** Motion from this frame back into the previous one. Absent at the start of a scene. */
  back?: Flow;
}

export interface Scene {
  /** Index of the first frame. */
  start: number;
  /** Colours learned from the footage. Index 0 is the background. */
  palette: string[];
}

export interface SegmentationResult {
  frames: SegmentedFrame[];
  scenes: Scene[];
  /** Whether labels stand for real source colours, so error against the source is meaningful. */
  trueColor: boolean;
  /** Splits labels into groups that never merge, such as subject and scenery. */
  group?: (label: number) => number;
}

/** Colours reserved for scenery in the layered engine. The subject gets the rest. */
export const SCENERY_COLORS = 6;
const SUBJECT_COLORS = 10;

/** Subject confidence from 0 to 255 for every pixel of a frame. */
type Cutout = (image: ImageData) => Promise<Uint8Array>;
const cutouts = new Map<string, Promise<Cutout>>();
let reportLoading: ProgressCallback | undefined;
const MATTE_CACHE_BYTES = 128e6;

/** The AI runtime cannot recover from a GPU failure, so the caller has to start over on the CPU. */
export const GPU_FAILURE = 'GpuFailure';
export const aiRuntime = { cpuOnly: false };

function gpuFailure(cause: unknown): never {
  throw Object.assign(new Error(`AI cutout failed on the GPU: ${cause}`), { name: GPU_FAILURE });
}

/** Remembers mattes by picture, so changing a setting does not run the model again. */
function remember(cutout: Cutout): Cutout {
  const known = new Map<string, Uint8Array>();
  let bytes = 0;
  return async (image) => {
    let hash = 0,
      check = 0;
    for (const v of new Uint32Array(image.data.buffer, image.data.byteOffset, image.width * image.height)) {
      hash = Math.imul(hash ^ v, 0x01000193);
      check = (Math.imul(check, 31) + v) | 0;
    }
    const key = [image.width, image.height, hash, check].join();
    const hit = known.get(key);
    if (hit) return hit;
    const matte = await cutout(image);
    known.set(key, matte);
    bytes += matte.length;
    for (const [old, { length }] of known) {
      if (bytes <= MATTE_CACHE_BYTES) break;
      known.delete(old);
      bytes -= length;
    }
    return matte;
  };
}

/** Loads a cutout model once. Later calls share it, even while it is still downloading. */
function loadCutout(id: PipelineSettings['aiModel'], onProgress?: ProgressCallback): Promise<Cutout> {
  reportLoading = onProgress;
  let cutout = cutouts.get(id);
  if (!cutout) {
    cutouts.set(id, (cutout = createCutout(id)));
    cutout.catch(() => cutouts.delete(id));
  }
  return cutout;
}

async function createCutout(id: PipelineSettings['aiModel']): Promise<Cutout> {
  reportLoading?.('Loading AI model', 0.05, id);
  const { AutoModel, AutoProcessor, RawImage } = await import('@huggingface/transformers');
  // RMBG declares a model type it does not have, which makes `pipeline()` reject it.
  const custom = id === 'briaai/RMBG-1.4' && { config: { model_type: 'custom' } as never };
  const adapter = aiRuntime.cpuOnly
    ? null
    : await globalThis.navigator?.gpu?.requestAdapter().catch(() => null);
  const device = adapter ? 'webgpu' : 'wasm';
  const recover = (error: unknown) => {
    if (adapter) gpuFailure(error);
    throw error;
  };
  const processor = await AutoProcessor.from_pretrained(id, custom || {});
  const model = await AutoModel.from_pretrained(id, {
    ...custom,
    device,
    dtype: !adapter ? 'q8' : adapter.features.has('shader-f16') ? 'fp16' : 'fp32',
    progress_callback: (info) => {
      if ('progress' in info && 'file' in info)
        reportLoading?.(`Downloading AI model (${device.toUpperCase()})`, info.progress / 100, info.file);
    },
  }).catch(recover);
  return remember(async ({ data, width, height }) => {
    const { pixel_values } = await processor(new RawImage(data, width, height, 4).rgb());
    const { output } = await model({ input: pixel_values }).catch(recover);
    const [rows, cols] = output.dims.slice(-2);
    return resampleMatte(output.to('float32').data, cols, rows, width, height);
  });
}

/** Scales a 0..1 matte to the frame, averaging so that its soft edge keeps its position. */
function resampleMatte(matte: Float32Array, cols: number, rows: number, width: number, height: number) {
  const out = new Uint8Array(width * height);
  const nx = Math.ceil(cols / width),
    ny = Math.ceil(rows / height);
  const clamp = (v: number, top: number) => Math.max(0, Math.min(top, v));
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++) {
          const u = clamp(((x + (i + 0.5) / nx) * cols) / width - 0.5, cols - 1),
            v = clamp(((y + (j + 0.5) / ny) * rows) / height - 0.5, rows - 1);
          const x0 = Math.floor(u),
            y0 = Math.floor(v) * cols;
          const x1 = Math.min(cols - 1, x0 + 1),
            y1 = Math.min((rows - 1) * cols, y0 + cols);
          const fx = u - x0,
            fy = v - Math.floor(v);
          sum +=
            (matte[y0 + x0] * (1 - fx) + matte[y0 + x1] * fx) * (1 - fy) +
            (matte[y1 + x0] * (1 - fx) + matte[y1 + x1] * fx) * fy;
        }
      out[y * width + x] = Math.round(255 * clamp(sum / (nx * ny), 1));
    }
  return out;
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Turns frames into label maps that stay stable over time, with a palette per scene. */
export async function segmentFrames(
  frames: ExtractedFrame[],
  settings: PipelineSettings,
  onProgress?: ProgressCallback,
  signal?: AbortSignal,
): Promise<SegmentationResult> {
  if (!frames.length) return { frames: [], scenes: [], trueColor: false };
  const starts = detectScenes(frames);
  const ranges = starts.map((start, i) => frames.slice(start, starts[i + 1]));
  const report = async (stage: string, done: number) => {
    onProgress?.(stage, done / frames.length, `Frame ${done} / ${frames.length}`);
    if (done % 3 === 0) await pause();
    signal?.throwIfAborted();
  };
  const result: SegmentationResult = { frames: [], scenes: [], trueColor: false };

  if (settings.segmentation === 'color-cel' || settings.segmentation === 'ai-webgpu') {
    const ai = settings.segmentation === 'ai-webgpu';
    const layered = ai && settings.engine === 'layered';
    const silhouette = ai && !layered && settings.bands <= 1;
    result.trueColor = !silhouette;
    if (ai) result.group = layered ? (l) => Number(l >= SCENERY_COLORS) : (l) => Number(l > 0);
    const cutout = ai ? await loadCutout(settings.aiModel, onProgress) : null;
    for (const [i, range] of ranges.entries()) {
      const { width, height } = range[0].imageData;
      const filtered: Uint8Array[] = [];
      let steady: Float32Array | null = null;
      for (const { imageData } of range) {
        const rgb = extractRgb(imageData.data, width * height);
        const soft =
          settings.preBlur > 0 ? bilateralFilterRgb(rgb, width, height, settings.preBlur, 34) : rgb;
        const stable = applyMotionAwareTemporalRgb(soft, steady, settings.temporalSmooth, 30);
        steady = stable.asFloat;
        filtered.push(stable.asU8);
        await report('Smoothing textures', starts[i] + filtered.length);
      }
      const mattes: Float32Array[] = [],
        masks: Uint8Array[] = [];
      const cutoff = settings.threshold >= 0 ? settings.threshold : 128;
      if (cutout) {
        for (const { imageData } of range) {
          const matte = applyTemporalEma(
            await cutout(imageData),
            mattes[mattes.length - 1] ?? null,
            settings.temporalSmooth,
          );
          mattes.push(matte);
          const mask = Uint8Array.from(matte, (v) => Number(v >= cutoff !== settings.invert));
          dropSpecks(mask, width, settings.minArea * 2);
          masks.push(mask);
          await report('Cutting out the subject', starts[i] + masks.length);
        }
      }
      const scene = await labelScene(range, filtered, settings, {
        masks: ai ? masks : undefined,
        mattes,
        cutoff,
        scenery: layered ? SCENERY_COLORS : 1,
        subject: layered ? SUBJECT_COLORS : settings.bands,
        silhouette,
        group: result.group,
        report: (n) => report('Assigning colours', starts[i] + n),
      });
      result.frames.push(...scene.frames);
      result.scenes.push({ start: starts[i], palette: scene.palette });
    }
    return result;
  }

  // Silhouettes and brightness tiers work on a single channel.
  const tiers = settings.segmentation === 'cel-bands' ? Math.max(2, Math.min(6, settings.bands)) : 1;
  for (const [i, range] of ranges.entries()) {
    const { width, height } = range[0].imageData;
    const count = width * height;
    const backdrop =
      settings.segmentation === 'diff-key' ? estimateBorderBackground(range[0].imageData) : null;
    const histogram = new Float64Array(256);
    const fields: Float32Array[] = [];
    for (const { imageData } of range) {
      let gray = computeLuminance(imageData.data, count);
      if (backdrop)
        for (let p = 0; p < count; p++)
          gray[p] = Math.min(
            255,
            0.65 * Math.hypot(...backdrop.map((v, c) => imageData.data[4 * p + c] - v)),
          );
      if (settings.preBlur > 0) gray = boxBlurGray(gray, width, height, settings.preBlur);
      const field = applyTemporalEma(gray, fields[fields.length - 1] ?? null, settings.temporalSmooth);
      fields.push(field);
      for (const v of field) histogram[Math.round(v)]++;
      await report('Reading brightness', starts[i] + fields.length);
    }
    // One set of thresholds per scene. Per-frame ones make the outline breathe.
    let levels: number[];
    if (settings.segmentation === 'cel-bands') {
      const low = percentile(histogram, 0.03),
        span = Math.max(16, percentile(histogram, 0.97) - low);
      levels = Array.from({ length: tiers }, (_, k) => low + (span * (k + 1)) / (tiers + 1));
    } else {
      const auto = otsuThreshold(histogram) + 0.5;
      levels = [settings.threshold >= 0 ? settings.threshold : backdrop ? Math.max(24, auto) : auto];
    }
    if (settings.invert) levels.reverse();
    for (const [k, field] of fields.entries()) {
      const labels = new Uint8Array(count);
      for (let p = 0; p < count; p++)
        for (const level of levels) labels[p] += Number(field[p] >= level !== settings.invert);
      dropSpecks(labels, width, settings.minArea);
      const { index, time } = range[k];
      result.frames.push({
        index,
        time,
        width,
        height,
        labels,
        alphaMask: labels.map((l) => Math.round((255 * l) / tiers)),
        maxBand: tiers,
        edges: (p, q, a, b) => fieldEdges(field, levels[a - 1])(p, q, a, b),
      });
    }
    const palette = Array.from({ length: tiers + 1 }, (_, k) => {
      const v = (245 * k) / tiers;
      return rgbToHex(v, v, v);
    });
    result.scenes.push({ start: starts[i], palette });
  }
  return result;
}

interface SceneOptions {
  masks?: Uint8Array[];
  mattes: Float32Array[];
  cutoff: number;
  scenery: number;
  subject: number;
  silhouette: boolean;
  group?: (label: number) => number;
  report: (done: number) => Promise<void>;
}

/** Learns one scene's colours and assigns them, following labels along the motion. */
async function labelScene(
  range: ExtractedFrame[],
  filtered: Uint8Array[],
  settings: PipelineSettings,
  options: SceneOptions,
) {
  const { width, height } = range[0].imageData;
  const count = width * height;
  const { masks, mattes, cutoff, group } = options;
  let colors: Float32Array;
  let first = 0; // first label available to the subject
  if (masks) {
    const outside = masks.map((m) => m.map((v) => 1 - v));
    const scenery =
      options.scenery > 1
        ? learnPalette(filtered, width, options.scenery, outside)
        : Float32Array.of(18, 8, 36);
    const subject = options.silhouette
      ? Float32Array.of(247, 230, 51)
      : learnPalette(filtered, width, Math.max(1, Math.min(63, options.subject)), masks);
    first = options.scenery;
    // Unused scenery slots repeat the last colour, so the subject's labels stay put.
    colors = new Float32Array(3 * first + subject.length);
    for (let k = 0; k < first; k++) {
      const o = Math.min(3 * k, scenery.length - 3);
      colors.set(scenery.subarray(o, o + 3), 3 * k);
    }
    colors.set(subject, 3 * first);
  } else colors = learnPalette(filtered, width, Math.max(2, Math.min(64, settings.bands)));

  const lookups = masks
    ? [paletteLookup(colors.subarray(0, 3 * first)), paletteLookup(colors.subarray(3 * first))]
    : [paletteLookup(colors)];
  let labels = filtered.map((rgb, f) => {
    const out = new Uint8Array(count);
    for (let p = 0; p < count; p++) {
      const inside = masks?.[f][p] ?? 0;
      out[p] = lookups[inside](rgb[3 * p], rgb[3 * p + 1], rgb[3 * p + 2]) + inside * first;
    }
    return out;
  });

  // Paint large areas first and small details last. The colour that fills most
  // of the frame's edge becomes the background and needs no shape at all.
  const area = new Float64Array(colors.length / 3),
    edge = new Float64Array(area.length);
  for (const map of labels) {
    for (const l of map) area[l]++;
    for (let x = 0; x < width; x++) {
      edge[map[x]]++;
      edge[map[count - 1 - x]]++;
    }
    for (let y = 0; y < height; y++) {
      edge[map[y * width]]++;
      edge[map[(y + 1) * width - 1]]++;
    }
  }
  const slots = Array.from(area, (_, k) => k);
  const score = (k: number) => edge[k] * 3 + area[k] * 0.15;
  const sceneryEnd = masks ? first : slots.length;
  const back = slots.slice(0, sceneryEnd).reduce((a, b) => (score(b) > score(a) ? b : a));
  const order = slots.sort(
    (a, b) =>
      Number(b === back) - Number(a === back) ||
      Number(a >= sceneryEnd) - Number(b >= sceneryEnd) ||
      area[b] - area[a],
  );
  const rank = new Uint8Array(order.length);
  order.forEach((k, i) => (rank[k] = i));
  colors = Float32Array.from(order.flatMap((k) => [...colors.subarray(3 * k, 3 * k + 3)]));
  labels = labels.map((map) => map.map((l) => rank[l]));

  const frames: SegmentedFrame[] = [];
  for (const [f, map] of labels.entries()) {
    const rgb = filtered[f];
    let back: Flow | undefined;
    let prior: Uint8Array | null = null;
    if (f && settings.temporalSmooth > 0) {
      back = motionField(range[f].imageData, range[f - 1].imageData);
      prior = followLabels(labels[f - 1], back, width, height, NO_PRIOR);
    }
    if (!options.silhouette)
      smoothLabels(
        map,
        rgb,
        width,
        height,
        colors,
        prior,
        120 * (1 + settings.preBlur),
        3000 * settings.temporalSmooth,
        group,
      );
    const byColor = colorEdges(range[f].imageData.data, 4, colors);
    const byMatte = masks ? fieldEdges(mattes[f], cutoff) : null;
    const { index, time } = range[f];
    frames.push({
      index,
      time,
      width,
      height,
      labels: map,
      alphaMask: masks ? masks[f].map((v) => v * 255) : map.map((l) => (l ? 255 : 0)),
      maxBand: order.length - 1,
      back,
      edges:
        byMatte && group ? (p, q, a, b) => (group(a) === group(b) ? byColor : byMatte)(p, q, a, b) : byColor,
    });
    await options.report(f + 1);
  }
  const palette: string[] = [];
  for (let k = 0; k < colors.length; k += 3) palette.push(rgbToHex(colors[k], colors[k + 1], colors[k + 2]));
  return { frames, palette };
}

/** Relabels islands smaller than `minArea` to match what surrounds them. */
function dropSpecks(labels: Uint8Array, width: number, minArea: number) {
  for (let pass = 0; pass < 2; pass++) {
    const { ids, count } = connectedComponents(labels, width);
    const area = new Int32Array(count);
    for (const id of ids) area[id]++;
    const target = new Int16Array(count).fill(-1);
    for (let p = 1; p < ids.length; p++) {
      const id = ids[p];
      for (const q of [p % width ? p - 1 : p, p >= width ? p - width : p]) {
        const other = ids[q];
        if (other === id) continue;
        if (area[id] < minArea && area[other] >= area[id] && target[id] < 0) target[id] = labels[q];
        else if (area[other] < minArea && area[id] >= area[other] && target[other] < 0)
          target[other] = labels[p];
      }
    }
    for (let p = 0; p < ids.length; p++) if (target[ids[p]] >= 0) labels[p] = target[ids[p]];
  }
}

function percentile(histogram: Float64Array, share: number) {
  const goal = share * histogram.reduce((a, b) => a + b, 0);
  let sum = 0;
  for (let v = 0; v < 256; v++) if ((sum += histogram[v]) >= goal) return v;
  return 255;
}

function extractRgb(rgba: Uint8ClampedArray, pixelCount: number): Uint8Array {
  const rgb = new Uint8Array(pixelCount * 3);
  for (let i = 0; i < pixelCount; i++) {
    rgb[i * 3] = rgba[i * 4];
    rgb[i * 3 + 1] = rgba[i * 4 + 1];
    rgb[i * 3 + 2] = rgba[i * 4 + 2];
  }
  return rgb;
}

/**
 * Fast separable edge-preserving bilateral filter in RGB space.
 * Smooths paving-stone grain & fur noise into crisp flat graphic planes
 * while preserving strong silhouette edges (ears, paws, limbs, wheels).
 */
export function bilateralFilterRgb(
  src: Uint8Array,
  w: number,
  h: number,
  radius: number,
  sigmaColor: number,
): Uint8Array {
  const r = Math.max(1, Math.min(4, Math.round(radius)));
  const sigmaSpatial = Math.max(1, r * 0.85);
  const spatialW = new Float32Array(r + 1);
  for (let d = 0; d <= r; d++) {
    spatialW[d] = Math.exp(-(d * d) / (2 * sigmaSpatial * sigmaSpatial));
  }

  // Precompute range weight LUT for squared RGB diff (max 3 * 255^2 = 195075 -> bucket by /16)
  const lutLen = 12200;
  const rangeLut = new Float32Array(lutLen);
  const invTwoSigmaC2 = 1 / (2 * sigmaColor * sigmaColor * 3);
  for (let i = 0; i < lutLen; i++) {
    rangeLut[i] = Math.exp(-(i * 16) * invTwoSigmaC2);
  }

  const tmp = new Uint8Array(src.length);
  const dst = new Uint8Array(src.length);

  // Horizontal pass
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const ci = (row + x) * 3;
      const cr = src[ci];
      const cg = src[ci + 1];
      const cb = src[ci + 2];
      let sr = cr;
      let sg = cg;
      let sb = cb;
      let sw = 1;

      for (let d = 1; d <= r; d++) {
        const sp = spatialW[d];
        const xl = x - d >= 0 ? x - d : 0;
        const xr = x + d < w ? x + d : w - 1;

        const li = (row + xl) * 3;
        const lr = src[li];
        const lg = src[li + 1];
        const lb = src[li + 2];
        const ldist = ((lr - cr) * (lr - cr) + (lg - cg) * (lg - cg) + (lb - cb) * (lb - cb)) >> 4;
        const lw = sp * rangeLut[ldist < lutLen ? ldist : lutLen - 1];
        sr += lr * lw;
        sg += lg * lw;
        sb += lb * lw;
        sw += lw;

        const ri = (row + xr) * 3;
        const rr = src[ri];
        const rg = src[ri + 1];
        const rb = src[ri + 2];
        const rdist = ((rr - cr) * (rr - cr) + (rg - cg) * (rg - cg) + (rb - cb) * (rb - cb)) >> 4;
        const rw = sp * rangeLut[rdist < lutLen ? rdist : lutLen - 1];
        sr += rr * rw;
        sg += rg * rw;
        sb += rb * rw;
        sw += rw;
      }

      const inv = 1 / sw;
      tmp[ci] = Math.round(sr * inv);
      tmp[ci + 1] = Math.round(sg * inv);
      tmp[ci + 2] = Math.round(sb * inv);
    }
  }

  // Vertical pass
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const ci = (row + x) * 3;
      const cr = tmp[ci];
      const cg = tmp[ci + 1];
      const cb = tmp[ci + 2];
      let sr = cr;
      let sg = cg;
      let sb = cb;
      let sw = 1;

      for (let d = 1; d <= r; d++) {
        const sp = spatialW[d];
        const yt = y - d >= 0 ? y - d : 0;
        const yb = y + d < h ? y + d : h - 1;

        const ti = (yt * w + x) * 3;
        const tr = tmp[ti];
        const tg = tmp[ti + 1];
        const tb = tmp[ti + 2];
        const tdist = ((tr - cr) * (tr - cr) + (tg - cg) * (tg - cg) + (tb - cb) * (tb - cb)) >> 4;
        const tw = sp * rangeLut[tdist < lutLen ? tdist : lutLen - 1];
        sr += tr * tw;
        sg += tg * tw;
        sb += tb * tw;
        sw += tw;

        const bi = (yb * w + x) * 3;
        const br = tmp[bi];
        const bg = tmp[bi + 1];
        const bb = tmp[bi + 2];
        const bdist = ((br - cr) * (br - cr) + (bg - cg) * (bg - cg) + (bb - cb) * (bb - cb)) >> 4;
        const bw = sp * rangeLut[bdist < lutLen ? bdist : lutLen - 1];
        sr += br * bw;
        sg += bg * bw;
        sb += bb * bw;
        sw += bw;
      }

      const inv = 1 / sw;
      dst[ci] = Math.round(sr * inv);
      dst[ci + 1] = Math.round(sg * inv);
      dst[ci + 2] = Math.round(sb * inv);
    }
  }

  return dst;
}

/**
 * Motion-aware temporal RGB stabilization: locks static background colors across frames
 * while letting fast-moving foreground objects update immediately (zero ghosting!).
 */
function applyMotionAwareTemporalRgb(
  curr: Uint8Array,
  prev: Float32Array | null,
  strength: number,
  motionThresh: number,
): { asFloat: Float32Array; asU8: Uint8Array } {
  const n = curr.length;
  const asFloat = new Float32Array(n);
  const asU8 = new Uint8Array(n);
  const s = Math.max(0, Math.min(0.85, strength));

  if (!prev || s <= 0) {
    for (let i = 0; i < n; i++) {
      asFloat[i] = curr[i];
      asU8[i] = curr[i];
    }
    return { asFloat, asU8 };
  }

  const threshSq = motionThresh * motionThresh * 3;
  for (let i = 0; i < n; i += 3) {
    const dr = curr[i] - prev[i];
    const dg = curr[i + 1] - prev[i + 1];
    const db = curr[i + 2] - prev[i + 2];
    const distSq = dr * dr + dg * dg + db * db;
    // Fade temporal blending to 0 on real motion
    const w = distSq < threshSq ? s * (1 - distSq / threshSq) : 0;
    const keep = 1 - w;

    const r = curr[i] * keep + prev[i] * w;
    const g = curr[i + 1] * keep + prev[i + 1] * w;
    const b = curr[i + 2] * keep + prev[i + 2] * w;

    asFloat[i] = r;
    asFloat[i + 1] = g;
    asFloat[i + 2] = b;
    asU8[i] = Math.round(r);
    asU8[i + 1] = Math.round(g);
    asU8[i + 2] = Math.round(b);
  }

  return { asFloat, asU8 };
}

export function computeLuminance(rgba: Uint8ClampedArray, pixelCount: number): Uint8Array {
  const out = new Uint8Array(pixelCount);
  for (let i = 0; i < pixelCount; i++) {
    const o = i * 4;
    out[i] = Math.round(0.2126 * rgba[o] + 0.7152 * rgba[o + 1] + 0.0722 * rgba[o + 2]);
  }
  return out;
}

/** Best cutoff between dark and light for a 256-bin histogram. */
export function otsuThreshold(hist: ArrayLike<number>): number {
  let total = 0;
  for (let t = 0; t < 256; t++) total += hist[t];
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];

  let sumB = 0;
  let wB = 0;
  let maxVar = -1;
  let threshold = 128;

  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;

    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const diff = mB - mF;
    const betweenVar = wB * wF * diff * diff;
    if (betweenVar > maxVar) {
      maxVar = betweenVar;
      threshold = t;
    }
  }

  return threshold;
}

function boxBlurGray(src: Uint8Array, w: number, h: number, radius: number): Uint8Array {
  if (radius <= 0) return src;
  const tmp = new Uint8Array(w * h);
  const dst = new Uint8Array(w * h);
  const win = radius * 2 + 1;

  for (let y = 0; y < h; y++) {
    const row = y * w;
    let acc = 0;
    for (let k = -radius; k <= radius; k++) {
      acc += src[row + Math.max(0, Math.min(w - 1, k))];
    }
    for (let x = 0; x < w; x++) {
      tmp[row + x] = Math.round(acc / win);
      const leave = Math.max(0, x - radius);
      const enter = Math.min(w - 1, x + radius + 1);
      acc += src[row + enter] - src[row + leave];
    }
  }

  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let k = -radius; k <= radius; k++) {
      acc += tmp[Math.max(0, Math.min(h - 1, k)) * w + x];
    }
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = Math.round(acc / win);
      const leave = Math.max(0, y - radius);
      const enter = Math.min(h - 1, y + radius + 1);
      acc += tmp[enter * w + x] - tmp[leave * w + x];
    }
  }

  return dst;
}

function applyTemporalEma(current: Uint8Array, prev: Float32Array | null, alpha: number): Float32Array {
  const out = new Float32Array(current.length);
  const a = Math.max(0, Math.min(0.85, alpha));
  if (!prev || a === 0) {
    for (let i = 0; i < current.length; i++) out[i] = current[i];
    return out;
  }
  const keep = 1 - a;
  for (let i = 0; i < current.length; i++) {
    out[i] = current[i] * keep + prev[i] * a;
  }
  return out;
}

function estimateBorderBackground(img: ImageData): [number, number, number] {
  const { data, width, height } = img;
  let r = 0;
  let g = 0;
  let b = 0;
  let count = 0;
  const sample = (x: number, y: number) => {
    const o = (y * width + x) * 4;
    r += data[o];
    g += data[o + 1];
    b += data[o + 2];
    count++;
  };
  for (let x = 0; x < width; x += 2) {
    sample(x, 0);
    sample(x, height - 1);
  }
  for (let y = 0; y < height; y += 2) {
    sample(0, y);
    sample(width - 1, y);
  }
  return [r / count, g / count, b / count];
}

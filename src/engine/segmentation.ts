import type { ExtractedFrame, PipelineSettings, ProgressCallback } from './types';

/**
 * Each segmented frame is a Uint8Array of length width * height,
 * where 0 = background and 1..maxBand = foreground color/tone region index.
 */
export interface SegmentedFrame {
  index: number;
  time: number;
  width: number;
  height: number;
  /** Region index per pixel (0 = background, 1..maxBand = foreground). */
  labels: Uint8Array;
  /** Soft foreground confidence (0..255) used for mask preview. */
  alphaMask: Uint8Array;
  maxBand: number;
  /** True for cumulative luminance bands (labels >= b); false for disjoint color regions (labels === b). */
  stackedBands: boolean;
  ancestors?: Uint8Array[];
}

export interface SegmentationResult {
  frames: SegmentedFrame[];
  /**
   * True source colors learned from the video (index 0 = background, 1..maxBand = regions).
   * Luminance of each entry is used if the user switches to a stylized Amiga palette!
   */
  sourcePalette: string[];
}

// Lazy singleton for @huggingface/transformers segmentation model
let cachedAiModelId: string | null = null;
let cachedAiPipeline: ((input: unknown) => Promise<unknown>) | null = null;
let cachedAiDevice: 'webgpu' | 'wasm' = 'wasm';

export function getLoadedAiInfo(): { modelId: string | null; device: 'webgpu' | 'wasm' } {
  return { modelId: cachedAiModelId, device: cachedAiDevice };
}

async function ensureAiSegmenter(
  modelId: PipelineSettings['aiModel'],
  onProgress?: ProgressCallback,
): Promise<(input: unknown) => Promise<unknown>> {
  if (cachedAiPipeline && cachedAiModelId === modelId) {
    return cachedAiPipeline;
  }

  onProgress?.('Loading WebGPU AI model', 0.05, `Initializing ${modelId}…`);

  const transformers = await import('@huggingface/transformers');
  const hasWebGPU = typeof navigator !== 'undefined' && 'gpu' in navigator;
  let device: 'webgpu' | 'wasm' = hasWebGPU ? 'webgpu' : 'wasm';

  if (hasWebGPU) {
    try {
      const adapter = await (navigator as unknown as { gpu: { requestAdapter: () => Promise<unknown> } }).gpu.requestAdapter();
      if (!adapter) device = 'wasm';
    } catch {
      device = 'wasm';
    }
  }

  const progressCb = (info: { status?: string; progress?: number; file?: string }) => {
    if (typeof info?.progress === 'number') {
      onProgress?.(
        `Downloading ${modelId} (${device.toUpperCase()})`,
        Math.min(0.99, info.progress / 100),
        info.file ?? info.status ?? '',
      );
    }
  };

  let pipe: unknown;
  try {
    pipe = await transformers.pipeline('background-removal', modelId, {
      device,
      dtype: device === 'webgpu' ? 'fp32' : 'q8',
      progress_callback: progressCb,
    });
  } catch (err) {
    if (device === 'webgpu') {
      device = 'wasm';
      onProgress?.('Falling back to WASM runtime', 0.2, String(err));
      pipe = await transformers.pipeline('background-removal', modelId, {
        device: 'wasm',
        dtype: 'q8',
        progress_callback: progressCb,
      });
    } else {
      throw err;
    }
  }

  cachedAiModelId = modelId;
  cachedAiDevice = device;
  cachedAiPipeline = pipe as (input: unknown) => Promise<unknown>;
  return cachedAiPipeline;
}

/**
 * Segments a sequence of extracted frames into clean, temporally consistent label maps
 * plus a learned source palette.
 */
export async function segmentFrames(
  frames: ExtractedFrame[],
  settings: PipelineSettings,
  onProgress?: ProgressCallback,
  signal?: AbortSignal,
): Promise<SegmentationResult> {
  if (frames.length === 0) return { frames: [], sourcePalette: ['#10121a', '#f5efe6'] };
  const { width, height } = frames[0].imageData;
  const pixelCount = width * height;

  // -------------------------------------------------------------------------
  // MODE 1: True-Color Bilateral + Global K-Means++ Flat Polygon Rotoscope
  // -------------------------------------------------------------------------
  if (settings.segmentation === 'color-cel') {
    const K = Math.max(2, Math.min(64, settings.bands));
    const filteredRgbFrames: Uint8Array[] = [];
    let prevRgb: Float32Array | null = null;

    for (let i = 0; i < frames.length; i++) {
      if (typeof window!=='undefined' && i%4===0) await new Promise(resolve=>setTimeout(resolve,0));
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const rawRgb = extractRgb(frames[i].imageData.data, pixelCount);
      const bilateral = settings.preBlur > 0
        ? bilateralFilterRgb(rawRgb, width, height, settings.preBlur, 34)
        : rawRgb;

      const stabilized = applyMotionAwareTemporalRgb(bilateral, prevRgb, settings.temporalSmooth, 30);
      prevRgb = stabilized.asFloat;
      filteredRgbFrames.push(stabilized.asU8);

      onProgress?.('Smoothing textures (bilateral)', ((i + 1) / frames.length) * 0.45, `Frame ${i + 1} / ${frames.length}`);
    }

    onProgress?.('Learning global video palette (K-Means++)', 0.5, `Clustering ${K} graphic colors…`);
    const centroids = fitGlobalKMeansPalette(filteredRgbFrames, K);

    // Assign every pixel across all frames to nearest centroid & count global frequency
    const clusterCounts = new Float64Array(K);
    const borderCounts = new Float64Array(K);
    const rawAssignments: Uint8Array[] = [];

    for (let i = 0; i < filteredRgbFrames.length; i++) {
      if (typeof window!=='undefined' && i%4===0) await new Promise(resolve=>setTimeout(resolve,0));
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const rgb = filteredRgbFrames[i];
      const assign = new Uint8Array(pixelCount);

      for (let p = 0; p < pixelCount; p++) {
        const o = p * 3;
        const r = rgb[o];
        const g = rgb[o + 1];
        const b = rgb[o + 2];
        const best = nearestCentroid(r, g, b, centroids);
        assign[p] = best;
        clusterCounts[best]++;
      }

      // Track border pixels so the most common border region becomes the seamless background (index 0)
      for (let x = 0; x < width; x++) {
        borderCounts[assign[x]]++;
        borderCounts[assign[(height - 1) * width + x]]++;
      }
      for (let y = 0; y < height; y++) {
        borderCounts[assign[y * width]]++;
        borderCounts[assign[y * width + (width - 1)]]++;
      }

      rawAssignments.push(assign);
      onProgress?.('Quantizing color planes', 0.5 + ((i + 1) / frames.length) * 0.5, `Frame ${i + 1} / ${frames.length}`);
    }

    // Choose background cluster (dominant border/scene color) -> index 0
    // Sort remaining clusters by total pixel area DESCENDING so big mid-ground regions draw first
    // and small crisp details (eyes, ears, paws, wheels) always layer cleanly ON TOP!
    let bgCluster = 0;
    let bestBgScore = -1;
    for (let c = 0; c < K; c++) {
      const score = borderCounts[c] * 3 + clusterCounts[c] * 0.15;
      if (score > bestBgScore) {
        bestBgScore = score;
        bgCluster = c;
      }
    }

    const fgClusters = Array.from({ length: K }, (_, c) => c)
      .filter((c) => c !== bgCluster)
      .sort((a, b) => clusterCounts[b] - clusterCounts[a]);

    const order = [bgCluster, ...fgClusters];
    const oldToNew = new Uint8Array(K);
    const sourcePalette: string[] = new Array(K);
    for (let newIdx = 0; newIdx < K; newIdx++) {
      const oldIdx = order[newIdx];
      oldToNew[oldIdx] = newIdx;
      sourcePalette[newIdx] = rgbToHex(
        centroids[oldIdx * 3],
        centroids[oldIdx * 3 + 1],
        centroids[oldIdx * 3 + 2],
      );
    }

    // Paint a similar colour beneath each region. Simplifying a small island
    // then reveals its closest earlier colour instead of the global background.
    const ancestors=Array.from({length:K},()=>new Uint8Array(K));
    for(let i=1;i<K;i++) {
      const o=3*order[i];
      let best=Infinity,parent=0;
      for(let j=0;j<i;j++) {
        const p=3*order[j];
        const d=perceptualDistSq(centroids[o],centroids[o+1],centroids[o+2],
          centroids[p],centroids[p+1],centroids[p+2]);
        if(d<best){best=d;parent=j;}
      }
      ancestors[i].set(ancestors[parent]);
      ancestors[i][i]=1;
    }
    const segFrames: SegmentedFrame[] = rawAssignments.map((assign, i) => {
      const remapped = new Uint8Array(pixelCount);
      const alphaMask = new Uint8Array(pixelCount);
      for (let p = 0; p < pixelCount; p++) {
        const lbl = oldToNew[assign[p]];
        remapped[p] = lbl;
        alphaMask[p] = lbl === 0 ? 0 : 255;
      }
      const cleaned = despeckleLabels(remapped, width, height);
      return {
        index: frames[i].index,
        time: frames[i].time,
        width,
        height,
        labels: cleaned,
        ancestors,
        alphaMask,
        maxBand: K - 1,
        stackedBands: false,
      };
    });

    return { frames: segFrames, sourcePalette };
  }

  // -------------------------------------------------------------------------
  // MODE 2: WebGPU AI Subject Cutout (RMBG-1.4 / MODNet) — 9 Fingers & AI Cel
  // -------------------------------------------------------------------------
  if (settings.segmentation === 'ai-webgpu') {
    type RawImageCtor = new (data: Uint8ClampedArray, w: number, h: number, channels: 4) => unknown;
    const aiPipe = await ensureAiSegmenter(settings.aiModel, onProgress);
    const mod = await import('@huggingface/transformers');
    const RawImageClass = mod.RawImage as unknown as RawImageCtor;

    const cutoff = settings.threshold >= 0 ? settings.threshold : 128;
    const layered = settings.engine === 'layered';
    const fgBands = layered ? 10 : Math.max(1, Math.min(63, settings.bands));
    const masks: Uint8Array[] = [];
    const fgRgbs: Uint8Array[] = [];
    let prevMask: Float32Array | null = null;

    for (let i = 0; i < frames.length; i++) {
      if (typeof window!=='undefined' && i%4===0) await new Promise(resolve=>setTimeout(resolve,0));
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const rgba = frames[i].imageData.data;
      const rawImg = new RawImageClass(rgba, width, height, 4);
      const out = await aiPipe(rawImg);
      const rawAlpha = extractAlphaFromAiOutput(out, width, height);

      const smoothAlpha = applyTemporalEma(rawAlpha, prevMask, settings.temporalSmooth);
      prevMask = smoothAlpha;

      const binMask = new Uint8Array(pixelCount);
      for (let p = 0; p < pixelCount; p++) {
        const a = Math.max(0, Math.min(255, Math.round(smoothAlpha[p])));
        const isFg = settings.invert ? a < cutoff : a >= cutoff;
        binMask[p] = isFg ? 255 : 0;
      }
      masks.push(binMask);

      if (fgBands > 1) {
        const rawRgb = extractRgb(rgba, pixelCount);
        const smoothRgb = settings.preBlur > 0
          ? bilateralFilterRgb(rawRgb, width, height, settings.preBlur, 34)
          : rawRgb;
        fgRgbs.push(smoothRgb);
      }

      onProgress?.(
        `AI Subject Cutout (${cachedAiDevice.toUpperCase()})`,
        (i + 1) / frames.length,
        `Frame ${i + 1} / ${frames.length}`,
      );
    }

    if (fgBands === 1) {
      const segFrames: SegmentedFrame[] = masks.map((m, i) => {
        const labels = new Uint8Array(pixelCount);
        for (let p = 0; p < pixelCount; p++) labels[p] = m[p] > 0 ? 1 : 0;
        return {
          index: frames[i].index,
          time: frames[i].time,
          width,
          height,
          labels: despeckleLabels(labels, width, height),
          alphaMask: m,
          maxBand: 1,
          stackedBands: false,
        };
      });
      return { frames: segFrames, sourcePalette: ['#120824', '#f7e633'] };
    }

    // Multi-color K-Means++ strictly INSIDE the AI-isolated subject!
    const centroids = fitGlobalKMeansPalette(fgRgbs, fgBands, masks);
    const clusterCounts = new Float64Array(fgBands);
    const rawAssigns: Uint8Array[] = [];

    for (let i = 0; i < fgRgbs.length; i++) {
      const rgb = fgRgbs[i];
      const mask = masks[i];
      const assign = new Uint8Array(pixelCount);
      for (let p = 0; p < pixelCount; p++) {
        if (mask[p] === 0) {
          assign[p] = 0;
          continue;
        }
        const o = p * 3;
        const best = nearestCentroid(rgb[o], rgb[o + 1], rgb[o + 2], centroids);
        assign[p] = best + 1;
        clusterCounts[best]++;
      }
      rawAssigns.push(assign);
    }

    const sortedFg = Array.from({ length: fgBands }, (_, c) => c).sort((a, b) => clusterCounts[b] - clusterCounts[a]);
    const oldToNew = new Uint8Array(fgBands + 1);
    const sourcePalette: string[] = ['#120824'];
    for (let k = 0; k < fgBands; k++) {
      const oldIdx = sortedFg[k];
      oldToNew[oldIdx + 1] = k + 1;
      sourcePalette.push(rgbToHex(centroids[oldIdx * 3], centroids[oldIdx * 3 + 1], centroids[oldIdx * 3 + 2]));
    }

    const segFrames: SegmentedFrame[] = rawAssigns.map((assign, i) => {
      const labels = new Uint8Array(pixelCount);
      for (let p = 0; p < pixelCount; p++) labels[p] = oldToNew[assign[p]];
      return {
        index: frames[i].index,
        time: frames[i].time,
        width,
        height,
        labels: despeckleLabels(labels, width, height),
        alphaMask: masks[i],
        maxBand: fgBands,
        stackedBands: false,
      };
    });
    if (layered) {
      const background = masks.map(mask => mask.map(v => 255-v));
      const bg = fitGlobalKMeansPalette(fgRgbs, 6, background);
      const colors = Array.from({length:6}, (_,k)=>rgbToHex(bg[3*k],bg[3*k+1],bg[3*k+2]));
      for (const [i,seg] of segFrames.entries()) {
        const rgb = fgRgbs[i];
        for (let p=0;p<pixelCount;p++) {
          seg.labels[p] = seg.labels[p] ? seg.labels[p]+5 :
            nearestCentroid(rgb[p*3],rgb[p*3+1],rgb[p*3+2],bg);
        }
        seg.maxBand=15;
      }
      return { frames:segFrames, sourcePalette:[...colors,...sourcePalette.slice(1)] };
    }

    return { frames: segFrames, sourcePalette };
  }

  // -------------------------------------------------------------------------
  // MODE 3 / 4 / 5: Luma Silhouette, Luminance Cel Bands, Background Diff Key
  // -------------------------------------------------------------------------
  const bgRef = settings.segmentation === 'diff-key' ? estimateBorderBackground(frames[0].imageData) : null;
  const results: SegmentedFrame[] = [];
  let prevFloatMask: Float32Array | null = null;
  let prevBandFloat: Float32Array | null = null;

  for (let i = 0; i < frames.length; i++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const frame = frames[i];
    const rgba = frame.imageData.data;

    let luma = computeLuminance(rgba, pixelCount);
    if (settings.preBlur > 0) {
      luma = boxBlurGray(luma, width, height, settings.preBlur);
    }

    const labels = new Uint8Array(pixelCount);
    const alphaMask = new Uint8Array(pixelCount);
    let maxBand = 1;
    let stackedBands = false;

    if (settings.segmentation === 'cel-bands') {
      maxBand = Math.max(2, Math.min(6, settings.bands));
      stackedBands = true;
      const smoothLuma = applyTemporalEma(luma, prevBandFloat, settings.temporalSmooth);
      prevBandFloat = smoothLuma;

      const { low, high } = computePercentiles(smoothLuma, 0.03, 0.97);
      const span = Math.max(16, high - low);

      for (let p = 0; p < pixelCount; p++) {
        const raw = (smoothLuma[p] - low) / span;
        const clamped = Math.max(0, Math.min(0.9999, settings.invert ? 1 - raw : raw));
        const tier = Math.floor(clamped * (maxBand + 1));
        labels[p] = tier;
        alphaMask[p] = tier > 0 ? Math.round((tier / maxBand) * 255) : 0;
      }
    } else if (settings.segmentation === 'diff-key' && bgRef) {
      const diff = new Uint8Array(pixelCount);
      for (let p = 0; p < pixelCount; p++) {
        const o = p * 4;
        const dr = rgba[o] - bgRef[0];
        const dg = rgba[o + 1] - bgRef[1];
        const db = rgba[o + 2] - bgRef[2];
        diff[p] = Math.min(255, Math.round(Math.sqrt(dr * dr + dg * dg + db * db) * 0.65));
      }
      const blurred = settings.preBlur > 0 ? boxBlurGray(diff, width, height, settings.preBlur) : diff;
      const smoothDiff = applyTemporalEma(blurred, prevFloatMask, settings.temporalSmooth);
      prevFloatMask = smoothDiff;

      const cutoff = settings.threshold >= 0 ? settings.threshold : Math.max(24, otsuThreshold(blurred));
      for (let p = 0; p < pixelCount; p++) {
        const v = smoothDiff[p];
        alphaMask[p] = Math.min(255, Math.round(v));
        const isFg = settings.invert ? v < cutoff : v >= cutoff;
        labels[p] = isFg ? 1 : 0;
      }
    } else {
      const smoothLuma = applyTemporalEma(luma, prevFloatMask, settings.temporalSmooth);
      prevFloatMask = smoothLuma;

      const u8Smooth = new Uint8Array(pixelCount);
      for (let p = 0; p < pixelCount; p++) u8Smooth[p] = Math.round(smoothLuma[p]);

      const cutoff = settings.threshold >= 0 ? settings.threshold : otsuThreshold(u8Smooth);
      for (let p = 0; p < pixelCount; p++) {
        const v = u8Smooth[p];
        const bright = settings.threshold < 0 ? v > cutoff : v >= cutoff;
        const isFg = settings.invert ? !bright : bright;
        labels[p] = isFg ? 1 : 0;
        alphaMask[p] = isFg ? 255 : 0;
      }
    }

    results.push({
      index: frame.index,
      time: frame.time,
      width,
      height,
      labels: despeckleLabels(labels, width, height),
      alphaMask,
      maxBand,
      stackedBands,
    });

    onProgress?.('Segmenting frames', (i + 1) / frames.length, `Frame ${i + 1} / ${frames.length}`);
  }

  // Generate monotonic grayscale source palette fallback
  const maxB = results[0]?.maxBand ?? 1;
  const sourcePalette = Array.from({ length: maxB + 1 }, (_, i) => {
    const v = Math.round((i / Math.max(1, maxB)) * 245);
    return rgbToHex(v, v, v);
  });

  return { frames: results, sourcePalette };
}

// ============================================================================
// RGB Edge-Preserving Bilateral Filter + Global K-Means++ Clustering
// ============================================================================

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

/** Perceptual weighted RGB squared distance (Redmean approximation). */
function perceptualDistSq(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number): number {
  const rMean = (r1 + r2) * 0.5;
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return (2 + rMean / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rMean) / 256) * db * db;
}

function nearestCentroid(r: number, g: number, b: number, centroids: Float32Array): number {
  const K = centroids.length / 3;
  let best = 0;
  let bestDist = Infinity;
  for (let c = 0; c < K; c++) {
    const o = c * 3;
    const d = perceptualDistSq(r, g, b, centroids[o], centroids[o + 1], centroids[o + 2]);
    if (d < bestDist) {
      bestDist = d;
      best = c;
    }
  }
  return best;
}

/**
 * Deterministic K-Means++ palette learning across all frames of a clip.
 * Produces rock-solid, vibrant flat graphic colors that never flicker between frames.
 */
export function fitGlobalKMeansPalette(
  rgbFrames: Uint8Array[],
  K: number,
  optionalMasks?: Uint8Array[],
): Float32Array {
  const maxSamples = Math.max(6000, 500*K);
  const totalPixels = rgbFrames.reduce((sum, f) => sum + f.length / 3, 0);
  const stride = Math.max(1, Math.floor(totalPixels / maxSamples));

  const samples: number[] = [];
  for (let fi = 0; fi < rgbFrames.length; fi++) {
    const rgb = rgbFrames[fi];
    const mask = optionalMasks?.[fi];
    const pixCount = rgb.length / 3;
    for (let p = (fi*7919) % stride; p < pixCount; p += stride) {
      if (mask && mask[p] === 0) continue;
      const o = p * 3;
      samples.push(rgb[o], rgb[o + 1], rgb[o + 2]);
    }
  }

  const sampleCount = samples.length / 3;
  const centroids = new Float32Array(K * 3);
  if (sampleCount === 0) return centroids;

  // Deterministic K-Means++ initialization (pick darkest/median seed, then farthest points)
  centroids[0] = samples[0];
  centroids[1] = samples[1];
  centroids[2] = samples[2];

  const minDists = new Float64Array(sampleCount).fill(Infinity);
  for (let c = 1; c < K; c++) {
    const prevO = (c - 1) * 3;
    const pr = centroids[prevO];
    const pg = centroids[prevO + 1];
    const pb = centroids[prevO + 2];

    let farthestIdx = 0;
    let farthestDist = -1;

    for (let s = 0; s < sampleCount; s++) {
      const so = s * 3;
      const d = perceptualDistSq(samples[so], samples[so + 1], samples[so + 2], pr, pg, pb);
      if (d < minDists[s]) minDists[s] = d;
      if (minDists[s] > farthestDist) {
        farthestDist = minDists[s];
        farthestIdx = s;
      }
    }

    centroids[c * 3] = samples[farthestIdx * 3];
    centroids[c * 3 + 1] = samples[farthestIdx * 3 + 1];
    centroids[c * 3 + 2] = samples[farthestIdx * 3 + 2];
  }

  // 12 Lloyd iterations
  const sums = new Float64Array(K * 3);
  const counts = new Int32Array(K);

  for (let iter = 0; iter < 12; iter++) {
    sums.fill(0);
    counts.fill(0);

    for (let s = 0; s < sampleCount; s++) {
      const so = s * 3;
      const r = samples[so];
      const g = samples[so + 1];
      const b = samples[so + 2];
      const best = nearestCentroid(r, g, b, centroids);
      sums[best * 3] += r;
      sums[best * 3 + 1] += g;
      sums[best * 3 + 2] += b;
      counts[best]++;
    }

    let maxShift = 0;
    for (let c = 0; c < K; c++) {
      if (counts[c] === 0) continue;
      const inv = 1 / counts[c];
      const nr = sums[c * 3] * inv;
      const ng = sums[c * 3 + 1] * inv;
      const nb = sums[c * 3 + 2] * inv;
      const shift = Math.abs(nr - centroids[c * 3]) + Math.abs(ng - centroids[c * 3 + 1]) + Math.abs(nb - centroids[c * 3 + 2]);
      if (shift > maxShift) maxShift = shift;
      centroids[c * 3] = nr;
      centroids[c * 3 + 1] = ng;
      centroids[c * 3 + 2] = nb;
    }

    if (maxShift < 0.5) break;
  }

  return centroids;
}

function rgbToHex(r: number, g: number, b: number): string {
  return (
    '#' +
    [r, g, b]
      .map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0'))
      .join('')
  );
}

// ============================================================================
// Classic Utilities
// ============================================================================

function extractAlphaFromAiOutput(output: unknown, targetW: number, targetH: number): Uint8Array {
  const item = Array.isArray(output) ? output[0] : output;
  const img = (item && typeof item === 'object' && 'mask' in item ? (item as { mask: unknown }).mask : item) as {
    data?: Uint8Array | Uint8ClampedArray;
    width?: number;
    height?: number;
    channels?: number;
  };

  if (!img?.data || !img.width || !img.height) {
    throw Error('The AI model returned no usable mask. Try another model or the Faithful preset.');
  }

  const srcW = img.width;
  const srcH = img.height;
  const channels = img.channels ?? Math.round(img.data.length / (srcW * srcH));
  const out = new Uint8Array(targetW * targetH);

  for (let y = 0; y < targetH; y++) {
    const sy = Math.min(srcH - 1, Math.floor((y / targetH) * srcH));
    for (let x = 0; x < targetW; x++) {
      const sx = Math.min(srcW - 1, Math.floor((x / targetW) * srcW));
      const idx = (sy * srcW + sx) * channels;
      out[y * targetW + x] = channels >= 4 ? img.data[idx + 3] : img.data[idx];
    }
  }
  return out;
}

export function computeLuminance(rgba: Uint8ClampedArray, pixelCount: number): Uint8Array {
  const out = new Uint8Array(pixelCount);
  for (let i = 0; i < pixelCount; i++) {
    const o = i * 4;
    out[i] = Math.round(0.2126 * rgba[o] + 0.7152 * rgba[o + 1] + 0.0722 * rgba[o + 2]);
  }
  return out;
}

export function otsuThreshold(gray: Uint8Array): number {
  const hist = new Int32Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;

  const total = gray.length;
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

function applyTemporalEma(
  current: Uint8Array,
  prev: Float32Array | null,
  alpha: number,
): Float32Array {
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

function computePercentiles(arr: Float32Array, pLow: number, pHigh: number): { low: number; high: number } {
  const hist = new Int32Array(256);
  for (let i = 0; i < arr.length; i++) {
    const v = Math.max(0, Math.min(255, Math.round(arr[i])));
    hist[v]++;
  }
  const lowTarget = arr.length * pLow;
  const highTarget = arr.length * pHigh;
  let acc = 0;
  let low = 0;
  let high = 255;
  let foundLow = false;
  for (let i = 0; i < 256; i++) {
    acc += hist[i];
    if (!foundLow && acc >= lowTarget) {
      low = i;
      foundLow = true;
    }
    if (acc >= highTarget) {
      high = i;
      break;
    }
  }
  return { low, high };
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

/**
 * Gentle despeckle: only flips 1-pixel isolated noise specks (where 0 or 1 of the 8 neighbors
 * share the center pixel's label), preserving thin details like ears, tails, and wheels!
 */
function despeckleLabels(labels: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(labels);
  const counts = new Uint8Array(64);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      counts.fill(0);
      const center = labels[y * w + x];
      let bestLabel = center;
      let bestCount = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const row = (y + dy) * w;
        for (let dx = -1; dx <= 1; dx++) {
          const l = labels[row + x + dx];
          const c = ++counts[l];
          if (c > bestCount) {
            bestCount = c;
            bestLabel = l;
          }
        }
      }
      // Only eliminate isolated 1-2px specks (center + at most 1 neighbor = count <= 2)
      if (counts[center] <= 2) {
        out[y * w + x] = bestLabel;
      }
    }
  }
  return out;
}

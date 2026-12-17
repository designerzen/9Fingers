import type { ExtractedFrame, PipelineSettings, ProgressCallback } from './types';

/**
 * Each segmented frame is a Uint8Array of length width * height,
 * where 0 = background and 1..N = foreground color/tone band index.
 */
export interface SegmentedFrame {
  index: number;
  time: number;
  width: number;
  height: number;
  /** Band index per pixel (0 = background, 1..maxBand = foreground). */
  labels: Uint8Array;
  /** Soft foreground confidence (0..255) used for preview & temporal smoothing. */
  alphaMask: Uint8Array;
  maxBand: number;
}

// Lazy singleton for @huggingface/transformers segmentation model
let cachedAiModelId: string | null = null;
let cachedAiPipeline: ((input: unknown) => Promise<unknown>) | null = null;
let cachedAiDevice: 'webgpu' | 'wasm' = 'wasm';

export function getLoadedAiInfo(): { modelId: string | null; device: 'webgpu' | 'wasm' } {
  return { modelId: cachedAiModelId, device: cachedAiDevice };
}

/**
 * Loads an in-browser AI background-removal / subject matting model using
 * @huggingface/transformers (WebGPU when available, WASM fallback otherwise).
 */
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

  // Use pipeline('background-removal') in Transformers.js v3/v4, falling back to image-segmentation if needed
  let pipe: unknown;
  try {
    pipe = await transformers.pipeline('background-removal', modelId, {
      device,
      dtype: device === 'webgpu' ? 'fp32' : 'q8',
      progress_callback: progressCb,
    });
  } catch (err) {
    // Fallback to WASM if WebGPU kernel fails on older drivers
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
 * Segments a sequence of extracted frames into clean label maps with optional temporal stabilization.
 */
export async function segmentFrames(
  frames: ExtractedFrame[],
  settings: PipelineSettings,
  onProgress?: ProgressCallback,
  signal?: AbortSignal,
): Promise<SegmentedFrame[]> {
  if (frames.length === 0) return [];
  const { width, height } = frames[0].imageData;
  const pixelCount = width * height;

  // Optional clean-plate reference for difference key (border median or frame 0)
  const bgRef = settings.segmentation === 'diff-key' ? estimateBorderBackground(frames[0].imageData) : null;

  type RawImageCtor = new (data: Uint8ClampedArray, w: number, h: number, channels: 4) => unknown;
  let aiPipe: ((input: unknown) => Promise<unknown>) | null = null;
  let RawImageClass: RawImageCtor | null = null;

  if (settings.segmentation === 'ai-webgpu') {
    aiPipe = await ensureAiSegmenter(settings.aiModel, onProgress);
    const mod = await import('@huggingface/transformers');
    RawImageClass = mod.RawImage as unknown as RawImageCtor;
  }

  const results: SegmentedFrame[] = [];
  let prevFloatMask: Float32Array | null = null;
  let prevBandFloat: Float32Array | null = null;

  for (let i = 0; i < frames.length; i++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const frame = frames[i];
    const rgba = frame.imageData.data;

    // Pre-compute grayscale luminance (Rec.709)
    let luma = computeLuminance(rgba, pixelCount);
    if (settings.preBlur > 0) {
      luma = boxBlurGray(luma, width, height, settings.preBlur);
    }

    const labels = new Uint8Array(pixelCount);
    const alphaMask = new Uint8Array(pixelCount);
    let maxBand = 1;

    if (settings.segmentation === 'ai-webgpu' && aiPipe && RawImageClass) {
      const rawImg = new RawImageClass(rgba, width, height, 4);
      const out = await aiPipe(rawImg);
      const rawAlpha = extractAlphaFromAiOutput(out, width, height);

      // Temporal EMA smoothing on soft mask to kill per-frame edge jitter
      const smoothAlpha = applyTemporalEma(rawAlpha, prevFloatMask, settings.temporalSmooth);
      prevFloatMask = smoothAlpha;

      const cutoff = settings.threshold >= 0 ? settings.threshold : 128;
      maxBand = Math.max(1, settings.bands);

      for (let p = 0; p < pixelCount; p++) {
        const a = Math.max(0, Math.min(255, Math.round(smoothAlpha[p])));
        alphaMask[p] = a;
        const isFg = settings.invert ? a < cutoff : a >= cutoff;
        if (isFg) {
          if (maxBand === 1) {
            labels[p] = 1;
          } else {
            // Sub-divide the AI cutout by luminance into cel bands!
            const band = Math.min(maxBand, Math.max(1, Math.floor((luma[p] / 256) * maxBand) + 1));
            labels[p] = band;
          }
        }
      }
    } else if (settings.segmentation === 'cel-bands') {
      maxBand = Math.max(2, Math.min(5, settings.bands));
      // Temporal EMA on luminance itself for rock-solid cel bands!
      const smoothLuma = applyTemporalEma(luma, prevBandFloat, settings.temporalSmooth);
      prevBandFloat = smoothLuma;

      // Compute dynamic min/max (2nd..98th percentile) so bands always span the image contrast
      const { low, high } = computePercentiles(smoothLuma, 0.03, 0.97);
      const span = Math.max(16, high - low);

      for (let p = 0; p < pixelCount; p++) {
        const raw = (smoothLuma[p] - low) / span;
        const clamped = Math.max(0, Math.min(0.9999, settings.invert ? 1 - raw : raw));
        // Band 0 is darkest (background); bands 1..maxBand are foreground tiers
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
        // Euclidean RGB distance scaled to 0..255
        diff[p] = Math.min(255, Math.round(Math.sqrt(dr * dr + dg * dg + db * db) * 0.65));
      }
      const blurred = settings.preBlur > 0 ? boxBlurGray(diff, width, height, settings.preBlur) : diff;
      const smoothDiff = applyTemporalEma(blurred, prevFloatMask, settings.temporalSmooth);
      prevFloatMask = smoothDiff;

      const cutoff = settings.threshold >= 0 ? settings.threshold : Math.max(28, otsuThreshold(blurred));
      for (let p = 0; p < pixelCount; p++) {
        const v = smoothDiff[p];
        alphaMask[p] = Math.min(255, Math.round(v));
        const isFg = settings.invert ? v < cutoff : v >= cutoff;
        labels[p] = isFg ? 1 : 0;
      }
    } else {
      // Classic 9 Fingers High-Contrast Luma Silhouette
      const smoothLuma = applyTemporalEma(luma, prevFloatMask, settings.temporalSmooth);
      prevFloatMask = smoothLuma;

      const u8Smooth = new Uint8Array(pixelCount);
      for (let p = 0; p < pixelCount; p++) u8Smooth[p] = Math.round(smoothLuma[p]);

      const cutoff = settings.threshold >= 0 ? settings.threshold : otsuThreshold(u8Smooth);
      for (let p = 0; p < pixelCount; p++) {
        const v = u8Smooth[p];
        const isFg = settings.invert ? v < cutoff : v >= cutoff;
        labels[p] = isFg ? 1 : 0;
        alphaMask[p] = isFg ? 255 : 0;
      }
    }

    // Light morphological cleanup (3x3 majority filter) to remove 1px salt-and-pepper noise
    const cleaned = majorityFilterLabels(labels, width, height);

    results.push({
      index: frame.index,
      time: frame.time,
      width,
      height,
      labels: cleaned,
      alphaMask,
      maxBand,
    });

    onProgress?.(
      settings.segmentation === 'ai-webgpu'
        ? `AI Rotoscoping (${cachedAiDevice.toUpperCase()})`
        : 'Segmenting frames',
      (i + 1) / frames.length,
      `Frame ${i + 1} / ${frames.length}`,
    );
  }

  return results;
}

function extractAlphaFromAiOutput(output: unknown, targetW: number, targetH: number): Uint8Array {
  // Transformers.js background-removal returns either a RawImage or [RawImage] with RGBA (4 channels) or 1-channel mask
  const item = Array.isArray(output) ? output[0] : output;
  const img = (item && typeof item === 'object' && 'mask' in item ? (item as { mask: unknown }).mask : item) as {
    data?: Uint8Array | Uint8ClampedArray;
    width?: number;
    height?: number;
    channels?: number;
  };

  if (!img?.data || !img.width || !img.height) {
    return new Uint8Array(targetW * targetH);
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
      // For RGBA take alpha channel (idx + 3); for grayscale mask take channel 0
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

  // Horizontal pass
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

  // Vertical pass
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

function majorityFilterLabels(labels: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(labels);
  const counts = new Uint8Array(8);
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
      // Only flip isolated pixels (where center has <= 2 neighbors of its own class)
      if (counts[center] <= 2) {
        out[y * w + x] = bestLabel;
      }
    }
  }
  return out;
}

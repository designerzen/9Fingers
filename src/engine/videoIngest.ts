import {
  ALL_FORMATS,
  BlobSource,
  CanvasSink,
  Input,
  UrlSource,
  type InputVideoTrack,
} from 'mediabunny';
import type { ExtractedFrame, ProgressCallback } from './types';

export interface MediaSourceInfo {
  kind: 'video' | 'image' | 'synthetic' | '9f';
  name: string;
  duration: number;
  naturalWidth: number;
  naturalHeight: number;
  byteSize: number;
  url?: string;
  /** Container/codec summary detected by Mediabunny (e.g. "MP4 · avc"). */
  codecInfo?: string;
  decoderEngine?: 'mediabunny' | 'html-video';
}

export interface LoadedVideoHandle {
  info: MediaSourceInfo;
  /** Mediabunny Input + primary video track (preferred WebCodecs path). */
  mbInput?: Input;
  mbVideoTrack?: InputVideoTrack;
  /** Fallback HTMLVideoElement when WebCodecs cannot decode the track. */
  htmlVideo?: HTMLVideoElement;
  dispose: () => void;
}

/**
 * Computes aspect-ratio-preserving working dimensions (even integers >= 16)
 * so portrait, square, and widescreen sources NEVER get black letterbox/pillarbox bars!
 */
export function computeWorkingDimensions(
  naturalWidth: number,
  naturalHeight: number,
  maxDimension: number,
): { width: number; height: number } {
  const nw = Math.max(1, naturalWidth || 320);
  const nh = Math.max(1, naturalHeight || 200);
  const scale = maxDimension / Math.max(nw, nh);
  const width = Math.max(16, Math.round((nw * scale) / 2) * 2);
  const height = Math.max(16, Math.round((nh * scale) / 2) * 2);
  return { width, height };
}

/**
 * Opens a video File/Blob or URL with Mediabunny (MP4, MOV, WebM, MKV, MPEG-TS),
 * falling back to HTMLVideoElement if WebCodecs decoding is unavailable.
 */
export async function openVideoSource(
  source: File | string,
  name: string,
  byteSize = 0,
): Promise<LoadedVideoHandle> {
  const objectUrl = typeof source === 'string' ? source : URL.createObjectURL(source);
  const ownsObjectUrl = typeof source !== 'string';

  // 1. Try Mediabunny WebCodecs demuxer + decoder first
  if (typeof VideoDecoder !== 'undefined') {
    let input: Input | undefined;
    try {
      const mbSource = typeof source === 'string' ? new UrlSource(source) : new BlobSource(source);
      input = new Input({ source: mbSource, formats: ALL_FORMATS });

      const videoTrack = await input.getPrimaryVideoTrack();
      if (videoTrack && (await videoTrack.canDecode())) {
        const duration = await input.computeDuration([videoTrack]);
        const format = await input.getFormat();
        const codecLabel = videoTrack.codec ? `${format.name} · ${videoTrack.codec}` : format.name;

        const info: MediaSourceInfo = {
          kind: 'video',
          name,
          duration: Number.isFinite(duration) && duration > 0 ? duration : 4,
          naturalWidth: videoTrack.displayWidth || videoTrack.codedWidth || 320,
          naturalHeight: videoTrack.displayHeight || videoTrack.codedHeight || 200,
          byteSize: typeof source === 'string' ? byteSize : source.size,
          url: objectUrl,
          codecInfo: codecLabel,
          decoderEngine: 'mediabunny',
        };

        const mbInput = input;
        return {
          info,
          mbInput,
          mbVideoTrack: videoTrack,
          dispose: () => {
            mbInput.dispose();
            if (ownsObjectUrl) URL.revokeObjectURL(objectUrl);
          },
        };
      }
      input.dispose();
    } catch (err) {
      input?.dispose();
      console.warn('[9Fingers] Mediabunny probe failed, falling back to <video>:', err);
    }
  }

  // 2. Fallback: HTMLVideoElement probing
  const { video, info } = await probeHtmlVideo(objectUrl, name, byteSize);
  return {
    info: { ...info, decoderEngine: 'html-video' },
    htmlVideo: video,
    dispose: () => {
      video.src = '';
      if (ownsObjectUrl) URL.revokeObjectURL(objectUrl);
    },
  };
}

/**
 * Extracts evenly spaced frames from a LoadedVideoHandle into working-resolution ImageData.
 * Uses Mediabunny's CanvasSink (`canvasesAtTimestamps`) for single-pass, frame-accurate WebCodecs decoding.
 */
export async function extractVideoFrames(
  handle: LoadedVideoHandle,
  opts: {
    startTime: number;
    duration: number;
    fps: number;
    width: number;
    height: number;
  },
  onProgress?: ProgressCallback,
  signal?: AbortSignal,
): Promise<ExtractedFrame[]> {
  if (handle.mbVideoTrack) {
    return extractFramesWithMediabunny(handle.mbVideoTrack, handle.info.duration, opts, onProgress, signal);
  }
  if (handle.htmlVideo) {
    return extractFramesWithHtmlVideo(handle.htmlVideo, opts, onProgress, signal);
  }
  throw new Error('No readable video track available');
}

async function extractFramesWithMediabunny(
  videoTrack: InputVideoTrack,
  totalDuration: number,
  opts: {
    startTime: number;
    duration: number;
    fps: number;
    width: number;
    height: number;
  },
  onProgress?: ProgressCallback,
  signal?: AbortSignal,
): Promise<ExtractedFrame[]> {
  const firstTs = await videoTrack.getFirstTimestamp();
  const safeStart = Math.max(firstTs, opts.startTime);
  const availDur = Math.max(0.1, totalDuration - safeStart);
  const safeDur = Math.min(opts.duration, availDur);
  const frameCount = Math.max(1, Math.round(safeDur * opts.fps));

  const timestamps: number[] = new Array(frameCount);
  for (let i = 0; i < frameCount; i++) {
    timestamps[i] = Math.min(totalDuration - 0.001, safeStart + i / opts.fps);
  }

  const sink = new CanvasSink(videoTrack, {
    width: opts.width,
    height: opts.height,
    fit: 'fill',
    poolSize: 2,
  });

  // Working staging canvas matching exact aspect-preserved width x height (zero black bars)
  const stage = document.createElement('canvas');
  stage.width = opts.width;
  stage.height = opts.height;
  const ctx = stage.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D context unavailable');

  const frames: ExtractedFrame[] = [];
  let idx = 0;

  for await (const wrapped of sink.canvasesAtTimestamps(timestamps)) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    if (wrapped) {
      ctx.drawImage(wrapped.canvas as CanvasImageSource, 0, 0, opts.width, opts.height);
    } else {
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, opts.width, opts.height);
    }

    frames.push({
      index: idx,
      time: idx / opts.fps,
      imageData: ctx.getImageData(0, 0, opts.width, opts.height),
    });

    idx++;
    onProgress?.(
      'Decoding via Mediabunny (WebCodecs)',
      idx / frameCount,
      `Frame ${idx} / ${frameCount}`,
    );
  }

  return frames;
}

async function probeHtmlVideo(url: string, name: string, byteSize = 0): Promise<{
  video: HTMLVideoElement;
  info: MediaSourceInfo;
}> {
  const video = document.createElement('video');
  video.crossOrigin = 'anonymous';
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = url;

  await new Promise<void>((resolve, reject) => {
    const onLoaded = () => {
      cleanup();
      resolve();
    };
    const onErr = () => {
      cleanup();
      reject(new Error(`Could not decode video "${name}". Ensure it is a browser-supported MP4/WebM/MOV/MKV.`));
    };
    const cleanup = () => {
      video.removeEventListener('loadedmetadata', onLoaded);
      video.removeEventListener('error', onErr);
    };
    video.addEventListener('loadedmetadata', onLoaded);
    video.addEventListener('error', onErr);
  });

  return {
    video,
    info: {
      kind: 'video',
      name,
      duration: Number.isFinite(video.duration) ? video.duration : 4,
      naturalWidth: video.videoWidth || 320,
      naturalHeight: video.videoHeight || 200,
      byteSize,
      url,
    },
  };
}

async function extractFramesWithHtmlVideo(
  video: HTMLVideoElement,
  opts: {
    startTime: number;
    duration: number;
    fps: number;
    width: number;
    height: number;
  },
  onProgress?: ProgressCallback,
  signal?: AbortSignal,
): Promise<ExtractedFrame[]> {
  const canvas = document.createElement('canvas');
  canvas.width = opts.width;
  canvas.height = opts.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D context unavailable');

  const safeDur = Math.min(opts.duration, Math.max(0.2, (video.duration || opts.duration) - opts.startTime));
  const frameCount = Math.max(1, Math.round(safeDur * opts.fps));
  const frames: ExtractedFrame[] = [];

  for (let i = 0; i < frameCount; i++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const relTime = i / opts.fps;
    const seekTime = Math.min(video.duration - 0.01, opts.startTime + relTime);
    await seekVideo(video, Math.max(0, seekTime));

    ctx.drawImage(video, 0, 0, opts.width, opts.height);

    frames.push({
      index: i,
      time: relTime,
      imageData: ctx.getImageData(0, 0, opts.width, opts.height),
    });

    onProgress?.('Extracting video frames', (i + 1) / frameCount, `Frame ${i + 1} / ${frameCount}`);
  }

  return frames;
}

function seekVideo(video: HTMLVideoElement, targetTime: number): Promise<void> {
  return new Promise((resolve) => {
    if (Math.abs(video.currentTime - targetTime) < 0.002 && video.readyState >= 2) {
      resolve();
      return;
    }
    const onSeeked = () => {
      video.removeEventListener('seeked', onSeeked);
      resolve();
    };
    video.addEventListener('seeked', onSeeked, { once: true });
    video.currentTime = targetTime;
  });
}

/**
 * Probes an image URL to discover its exact natural dimensions.
 */
export async function probeImage(url: string, name: string, byteSize = 0): Promise<MediaSourceInfo> {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.src = url;
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error(`Failed to load image "${name}"`));
  });
  return {
    kind: 'image',
    name,
    duration: 1,
    naturalWidth: img.naturalWidth || 320,
    naturalHeight: img.naturalHeight || 200,
    byteSize,
    url,
  };
}

/**
 * Extracts a single static image into aspect-matched working-resolution ImageData (zero black bars).
 */
export async function extractImageFrames(
  url: string,
  width: number,
  height: number,
): Promise<ExtractedFrame[]> {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.src = url;
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('Failed to load image'));
  });

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D context unavailable');

  ctx.drawImage(img, 0, 0, width, height);

  return [{ index: 0, time: 0, imageData: ctx.getImageData(0, 0, width, height) }];
}

/**
 * Generates a built-in synthetic "9 Fingers Dancer" test clip right in memory
 * so users can immediately test rotoscoping, morphing, cel bands, and compression
 * without having to hunt for a video file first!
 */
export function generateSyntheticDancerFrames(opts: {
  duration: number;
  fps: number;
  width: number;
  height: number;
}): ExtractedFrame[] {
  const canvas = document.createElement('canvas');
  canvas.width = opts.width;
  canvas.height = opts.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D context unavailable');

  const frameCount = Math.max(2, Math.round(opts.duration * opts.fps));
  const frames: ExtractedFrame[] = [];
  const cx = opts.width * 0.5;
  const cy = opts.height * 0.54;
  const s = Math.min(opts.width, opts.height) / 200;

  for (let i = 0; i < frameCount; i++) {
    const t = i / opts.fps;
    const phase = (i / frameCount) * Math.PI * 2;

    const bgGrad = ctx.createRadialGradient(cx, cy - 10 * s, 10 * s, cx, cy, 130 * s);
    bgGrad.addColorStop(0, '#1d1d24');
    bgGrad.addColorStop(1, '#040407');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, opts.width, opts.height);

    ctx.fillStyle = '#15151e';
    ctx.beginPath();
    ctx.ellipse(cx, cy + 74 * s, 52 * s, 10 * s, 0, 0, Math.PI * 2);
    ctx.fill();

    const bounce = Math.sin(phase * 2) * 8 * s;
    const sway = Math.sin(phase) * 16 * s;
    const lean = Math.cos(phase) * 0.14;

    const hipX = cx + sway * 0.8;
    const hipY = cy + 12 * s + bounce;
    const shoulderX = hipX + Math.sin(lean) * 44 * s;
    const shoulderY = hipY - Math.cos(lean) * 44 * s;
    const headX = shoulderX + Math.sin(lean * 1.4) * 19 * s;
    const headY = shoulderY - Math.cos(lean * 1.4) * 19 * s;

    const drawLimb = (
      x1: number,
      y1: number,
      x2: number,
      y2: number,
      w1: number,
      w2: number,
      color: string,
    ) => {
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len;
      const ny = dx / len;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(x1 + nx * w1, y1 + ny * w1);
      ctx.lineTo(x2 + nx * w2, y2 + ny * w2);
      ctx.arc(x2, y2, w2, Math.atan2(ny, nx), Math.atan2(-ny, -nx));
      ctx.lineTo(x1 - nx * w1, y1 - ny * w1);
      ctx.arc(x1, y1, w1, Math.atan2(-ny, -nx), Math.atan2(ny, nx));
      ctx.closePath();
      ctx.fill();
    };

    const drawPose = (offsetX: number, color: string, scaleW: number) => {
      const ox = offsetX * s;
      const lKneeX = hipX - 16 * s + Math.sin(phase) * 14 * s + ox;
      const lKneeY = hipY + 30 * s + Math.cos(phase * 2) * 6 * s;
      const lFootX = lKneeX - 10 * s - Math.cos(phase) * 12 * s;
      const lFootY = hipY + 62 * s;

      const rKneeX = hipX + 16 * s + Math.cos(phase) * 16 * s + ox;
      const rKneeY = hipY + 28 * s - Math.sin(phase * 2) * 8 * s;
      const rFootX = rKneeX + 12 * s + Math.sin(phase) * 14 * s;
      const rFootY = hipY + 60 * s + Math.max(0, -Math.sin(phase * 2)) * -10 * s;

      drawLimb(hipX - 9 * s + ox, hipY, lKneeX, lKneeY, 9 * s * scaleW, 6.5 * s * scaleW, color);
      drawLimb(lKneeX, lKneeY, lFootX, lFootY, 6.5 * s * scaleW, 5 * s * scaleW, color);

      drawLimb(hipX + 9 * s + ox, hipY, rKneeX, rKneeY, 9 * s * scaleW, 6.5 * s * scaleW, color);
      drawLimb(rKneeX, rKneeY, rFootX, rFootY, 6.5 * s * scaleW, 5 * s * scaleW, color);

      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(shoulderX - 18 * s * scaleW + ox, shoulderY);
      ctx.lineTo(shoulderX + 18 * s * scaleW + ox, shoulderY);
      ctx.lineTo(hipX + 14 * s * scaleW + ox, hipY + 4 * s);
      ctx.lineTo(hipX - 14 * s * scaleW + ox, hipY + 4 * s);
      ctx.closePath();
      ctx.fill();

      const lElbowX = shoulderX - 32 * s - Math.cos(phase) * 10 * s + ox;
      const lElbowY = shoulderY + 12 * s + Math.sin(phase * 2) * 14 * s;
      const lHandX = lElbowX - 14 * s + Math.sin(phase) * 20 * s;
      const lHandY = lElbowY - 26 * s + Math.cos(phase) * 14 * s;

      const rElbowX = shoulderX + 34 * s + Math.sin(phase) * 12 * s + ox;
      const rElbowY = shoulderY + 8 * s - Math.cos(phase * 2) * 16 * s;
      const rHandX = rElbowX + 18 * s + Math.cos(phase * 2) * 12 * s;
      const rHandY = rElbowY - 22 * s - Math.sin(phase) * 18 * s;

      drawLimb(shoulderX - 15 * s + ox, shoulderY + 3 * s, lElbowX, lElbowY, 6.5 * s * scaleW, 5 * s * scaleW, color);
      drawLimb(lElbowX, lElbowY, lHandX, lHandY, 5 * s * scaleW, 4.2 * s * scaleW, color);

      drawLimb(shoulderX + 15 * s + ox, shoulderY + 3 * s, rElbowX, rElbowY, 6.5 * s * scaleW, 5 * s * scaleW, color);
      drawLimb(rElbowX, rElbowY, rHandX, rHandY, 5 * s * scaleW, 4.2 * s * scaleW, color);

      ctx.beginPath();
      ctx.arc(headX + ox, headY, 13 * s * scaleW, 0, Math.PI * 2);
      ctx.fill();

      const hairX = headX - 18 * s - Math.cos(phase) * 10 * s + ox;
      const hairY = headY + 4 * s + Math.sin(phase * 2) * 8 * s;
      drawLimb(headX - 6 * s + ox, headY - 4 * s, hairX, hairY, 7 * s * scaleW, 3 * s * scaleW, color);
    };

    drawPose(0, '#f8f8fc', 1.0);
    drawPose(-2.5, '#b6bac8', 0.82);
    drawPose(-4.5, '#6e7386', 0.56);

    frames.push({
      index: i,
      time: t,
      imageData: ctx.getImageData(0, 0, opts.width, opts.height),
    });
  }

  return frames;
}

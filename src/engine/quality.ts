import type { Contour, PipelineSettings, Point } from './types';
import type { SegmentedFrame } from './segmentation';
import { vectorizeSegmentedFrame } from './vectorizer';

export function unpack(palette: string[]) {
  return palette.map((hex) => {
    const v = parseInt(hex.slice(1), 16);
    return [v >> 16, (v >> 8) & 255, v & 255];
  });
}

// Sample pixel centres with the player's even-odd rule, including holes.
// Running on typed arrays also makes the objective reproducible outside a browser.
export function rasterize(contours: Contour[], w: number, h: number) {
  const pixels = new Uint8Array(w * h);
  const bands = new Map<number, Contour[]>();
  for (const c of contours) {
    if (!bands.has(c.colorIndex)) bands.set(c.colorIndex, []);
    bands.get(c.colorIndex)!.push(c);
  }
  for (const band of [...bands.keys()].sort((a, b) => a - b)) {
    const rows: number[][] = Array.from({ length: h }, () => []);
    for (const { points } of bands.get(band)!) {
      let a = points[points.length - 1];
      for (const b of points) {
        const start = Math.max(0, Math.ceil(Math.min(a.y, b.y) - 0.5));
        for (let y = start; y < h && y + 0.5 < Math.max(a.y, b.y); y++) {
          rows[y].push(a.x + ((b.x - a.x) * (y + 0.5 - a.y)) / (b.y - a.y));
        }
        a = b;
      }
    }
    rows.forEach((xs, y) => {
      xs.sort((a, b) => a - b);
      for (let j = 1; j < xs.length; j += 2) {
        const clamp = (x: number) => y * w + Math.min(w, Math.max(0, Math.ceil(x - 0.5)));
        pixels.fill(band, clamp(xs[j - 1]), clamp(xs[j]));
      }
    });
  }
  return pixels;
}

export function measure(
  source: Uint8ClampedArray,
  labels: Uint8Array,
  palette: string[],
  width: number,
  previous?: { source: Uint8ClampedArray; labels: Uint8Array },
) {
  const colors = unpack(palette);
  const heat = new Uint8ClampedArray(labels.length);
  let error = 0,
    edges = 0,
    preserved = 0,
    still = 0,
    flicker = 0;
  for (let p = 0; p < labels.length; p++) {
    const rgb = colors[labels[p]],
      i = p * 4;
    let sum = 0,
      motion = 0;
    for (let c = 0; c < 3; c++) {
      sum += (source[i + c] - rgb[c]) ** 2;
      if (previous) motion += Math.abs(previous.source[i + c] - source[i + c]);
    }
    heat[p] = Math.sqrt(sum / 3);
    error += sum;
    if (previous && motion < 12) {
      still++;
      if (previous.labels[p] !== labels[p]) flicker++;
    }
    for (const step of [1, width]) {
      if (p < step || (step === 1 && p % width === 0)) continue;
      const j = i - 4 * step;
      if (
        Math.abs(source[i] - source[j]) +
          Math.abs(source[i + 1] - source[j + 1]) +
          Math.abs(source[i + 2] - source[j + 2]) >
        90
      ) {
        edges++;
        if (labels[p] !== labels[p - step]) preserved++;
      }
    }
  }
  return {
    heat,
    rmse: Math.sqrt(error / (3 * labels.length)),
    edgeRecall: edges ? preserved / edges : null,
    flicker: still ? flicker / still : null,
  };
}

// Compare progressively finer candidates in source colours before any artistic remap.
// Penalise extra vertices and give the masked subject a larger share of the budget.
export function refine(
  seg: SegmentedFrame,
  settings: PipelineSettings,
  source: Uint8ClampedArray,
  palette: string[],
) {
  const colors = unpack(palette);
  const loops = new Map<number, Point[][]>();
  const candidates: Contour[][][] = [];
  const groups = Array.from({ length: seg.maxBand + 1 }, () => [] as Contour[]);
  for (let pass = 0; pass <= (settings.refinement ?? 0); pass++) {
    const contours = vectorizeSegmentedFrame(
      seg,
      {
        ...settings,
        simplifyEpsilon: Math.max(0.35, settings.simplifyEpsilon * 0.68 ** pass),
        minArea: Math.max(1, settings.minArea * 0.45 ** pass),
      },
      loops,
    );
    if (!settings.refinement) return contours;
    const bands = groups.map(() => [] as Contour[]);
    for (const c of contours) {
      for (const p of c.points) {
        p.x = Math.round(p.x);
        p.y = Math.round(p.y);
      }
      bands[c.colorIndex].push(c);
    }
    candidates.push(bands);
  }
  // Solve top-down. A covered pixel cannot reward any more geometry underneath.
  // Where the next layer is still unknown, use the nearest ancestor as the fallback.
  const covered = new Uint8Array(seg.width * seg.height);
  for (let band = seg.maxBand; band > 0; band--) {
    let parent = 0;
    for (let i = 1; i < band; i++) if (seg.ancestors?.[band][i] || seg.stackedBands) parent = i;
    let score = Infinity,
      chosen: Uint8Array | undefined;
    for (const bands of candidates) {
      const contours = bands[band];
      const pixels = rasterize(contours, seg.width, seg.height);
      let loss = contours.reduce((v, c) => v + 2200 * (c.points.length + 3), 0);
      for (let p = 0; p < pixels.length; p++) {
        if (covered[p] || !pixels[p]) continue;
        const i = p * 4;
        const weight = settings.engine === 'layered' && seg.alphaMask[p] ? 4 : 1;
        const back = colors[seg.labels[p] === band ? parent : seg.labels[p]];
        for (let c = 0; c < 3; c++) {
          loss += weight * ((source[i + c] - colors[band][c]) ** 2 - (source[i + c] - back[c]) ** 2);
        }
      }
      if (loss < score) {
        score = loss;
        chosen = pixels;
        groups[band] = contours;
      }
    }
    if (chosen) for (let p = 0; p < covered.length; p++) if (chosen[p]) covered[p] = 1;
  }
  return groups.flat();
}

import type { Point } from './types';
import { hexToRgb } from './color';

/**
 * Paints shapes into a label map the way every player does: in list order by
 * colour, with a nonzero fill. Samples pixel centres on plain arrays, so results
 * are the same in and out of a browser.
 */
export function rasterize(shapes: { colorIndex: number; points: Point[] }[], w: number, h: number) {
  const pixels = new Uint8Array(w * h);
  const bands = new Map<number, Point[][]>();
  for (const { colorIndex, points } of shapes) {
    if (!bands.has(colorIndex)) bands.set(colorIndex, []);
    bands.get(colorIndex)!.push(points);
  }
  for (const band of [...bands.keys()].sort((a, b) => a - b)) {
    const rows: [number, number][][] = Array.from({ length: h }, () => []);
    for (const points of bands.get(band)!) {
      let a = points[points.length - 1];
      for (const b of points) {
        const start = Math.max(0, Math.ceil(Math.min(a.y, b.y) - 0.5));
        for (let y = start; y < h && y + 0.5 < Math.max(a.y, b.y); y++)
          rows[y].push([a.x + ((b.x - a.x) * (y + 0.5 - a.y)) / (b.y - a.y), b.y > a.y ? 1 : -1]);
        a = b;
      }
    }
    const column = (x: number) => Math.min(w, Math.max(0, Math.ceil(x - 0.5)));
    rows.forEach((hits, y) => {
      hits.sort((a, b) => a[0] - b[0]);
      let winding = 0;
      for (let j = 0; j < hits.length - 1; j++) {
        winding += hits[j][1];
        if (winding) pixels.fill(band, y * w + column(hits[j][0]), y * w + column(hits[j + 1][0]));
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
  const colors = palette.map(hexToRgb);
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

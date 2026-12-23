import { DEFAULT_SETTINGS } from '../src/engine/palettes';
import { buildContour } from '../src/engine/vectorizer';
import type { Contour, ExtractedFrame, PipelineSettings, Point, VectorMovie } from '../src/engine/types';

export type Pixel = (x: number, y: number) => number[];

export function image(width: number, height: number, pixel: Pixel) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) data.set([...pixel(x, y), 255], 4 * (y * width + x));
  return { data, width, height, colorSpace: 'srgb' } as ImageData;
}

export const grey = (v: number) => [v, v, v];

export const clip = (width: number, height: number, ...frames: Pixel[]): ExtractedFrame[] =>
  frames.map((pixel, index) => ({ index, time: index / 12, imageData: image(width, height, pixel) }));

export const settings = (width: number, height: number, extra: Partial<PipelineSettings> = {}) => ({
  ...DEFAULT_SETTINGS,
  fps: 12,
  width,
  height,
  ...extra,
});

export const box = (x: number, y: number, w: number, h = w): Point[] => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];

export const shape = (points: Point[], colorIndex = 1, extra: Partial<Contour> = {}): Contour => ({
  ...buildContour(points, colorIndex),
  trackId: 1,
  ...extra,
});

export const movie = (frames: Contour[][], extra: Partial<VectorMovie> = {}): VectorMovie => ({
  version: 3,
  width: 32,
  height: 32,
  fps: 10,
  quantScale: 1,
  palette: ['#000000', '#ffffff', '#ff0000'],
  frames: frames.map((contours, index) => ({ index, time: index / 10, isKeyframe: !index, contours })),
  ...extra,
});

export const points = (m: VectorMovie) => m.frames.map((f) => f.contours.map((c) => c.points));

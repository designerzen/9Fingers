import type { Point } from './types';

type Image = Pick<ImageData, 'width' | 'height' | 'data'>;
export type Flow = (p: Point) => Point;

const BLOCK = 8;
const GUESSES = 3;

/** Carries the previous frame's labels along the motion. `back` points from this frame into that one. */
export function followLabels(before: Uint8Array, back: Flow, width: number, height: number, missing: number) {
  const out = new Uint8Array(before.length).fill(missing);
  for (let y = 0; y < height; y += BLOCK)
    for (let x = 0; x < width; x += BLOCK) {
      const d = back({ x, y });
      for (let j = y; j < Math.min(height, y + BLOCK); j++)
        for (let i = x; i < Math.min(width, x + BLOCK); i++) {
          const u = i + d.x,
            v = j + d.y;
          if (u >= 0 && v >= 0 && u < width && v < height) out[j * width + i] = before[v * width + u];
        }
    }
  return out;
}

/**
 * Estimates where each 8px block of `a` went in `b`. Searches a 4x smaller
 * image first so fast limbs are found, refines at full size, then takes a
 * median over neighbouring blocks to discard stray matches.
 */
export function motionField(a: Image, b: Image): Flow {
  const { width: w, height: h } = a;
  const cols = Math.ceil(w / BLOCK),
    rows = Math.ceil(h / BLOCK);
  const field = new Int16Array(cols * rows * 2);
  const sw = Math.max(1, w >> 2),
    sh = Math.max(1, h >> 2);
  const [smallA, smallB] = [a, b].map(({ data }) => {
    // Brightness is enough here. The full-size pass compares colours.
    const out = new Int16Array(sw * sh);
    for (let y = 0; y < sh; y++)
      for (let x = 0; x < sw; x++) {
        let sum = 0;
        for (let j = 0; j < 4; j++)
          for (let i = 0; i < 4; i++) {
            const o = 4 * (Math.min(h - 1, 4 * y + j) * w + Math.min(w - 1, 4 * x + i));
            sum += data[o] + 2 * data[o + 1] + data[o + 2];
          }
        out[y * sw + x] = sum >> 4;
      }
    return out;
  });
  const coarse = (cx: number, cy: number, dx: number, dy: number, limit: number) => {
    let loss = 6 * (Math.abs(dx) + Math.abs(dy));
    for (let j = -2; j <= 2 && loss < limit; j++)
      for (let i = -2; i <= 2; i++) {
        const x = cx + i,
          y = cy + j;
        if (x < 0 || y < 0 || x >= sw || y >= sh) continue;
        const u = x + dx,
          v = y + dy;
        if (u < 0 || v < 0 || u >= sw || v >= sh) {
          loss += 120;
          continue;
        }
        loss += Math.abs(smallA[y * sw + x] - smallB[v * sw + u]);
      }
    return loss;
  };
  const fine = (cx: number, cy: number, dx: number, dy: number, limit: number) => {
    let loss = Math.abs(dx) + Math.abs(dy);
    for (let j = -6; j <= 6 && loss < limit; j += 3)
      for (let i = -6; i <= 6; i += 3) {
        const x = cx + i,
          y = cy + j;
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        const u = x + dx,
          v = y + dy;
        if (u < 0 || v < 0 || u >= w || v >= h) {
          loss += 120;
          continue;
        }
        const p = 4 * (y * w + x),
          q = 4 * (v * w + u);
        loss +=
          Math.abs(a.data[p] - b.data[q]) +
          Math.abs(a.data[p + 1] - b.data[q + 1]) +
          Math.abs(a.data[p + 2] - b.data[q + 2]);
      }
    return loss;
  };
  for (let row = 0; row < rows; row++)
    for (let col = 0; col < cols; col++) {
      const cx = Math.min(w - 1, col * BLOCK + BLOCK / 2),
        cy = Math.min(h - 1, row * BLOCK + BLOCK / 2);
      let bx = 0,
        by = 0,
        best = fine(cx, cy, 0, 0, Infinity);
      const still = best;
      // About four levels per channel over 25 samples: compression noise.
      if (best > 300) {
        const sx = cx >> 2,
          sy = cy >> 2;
        // At this size a fast move can look like several others. Compare
        // the best few at full size.
        const guesses: number[][] = [];
        let limit = coarse(sx, sy, 0, 0, Infinity);
        for (let dy = -6; dy <= 6; dy++)
          for (let dx = -6; dx <= 6; dx++) {
            const loss = coarse(sx, sy, dx, dy, limit);
            if (loss >= limit) continue;
            guesses.push([dx * 4, dy * 4, loss]);
            if (guesses.length > GUESSES) {
              guesses.sort((p, q) => p[2] - q[2]).pop();
              limit = guesses[GUESSES - 1][2];
            }
          }
        const probe = (dx: number, dy: number) => {
          const loss = fine(cx, cy, dx, dy, best);
          if (loss < best) {
            best = loss;
            bx = dx;
            by = dy;
          }
        };
        for (const [gx, gy] of guesses)
          for (let dy = -2; dy <= 2; dy += 2) for (let dx = -2; dx <= 2; dx += 2) probe(gx + dx, gy + dy);
        const ox = bx,
          oy = by;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) probe(ox + dx, oy + dy);
      }
      // New content has no true match. Only trust a move that explains most of the change.
      if (best > still * 0.45) bx = by = 0;
      field[2 * (row * cols + col)] = bx;
      field[2 * (row * cols + col) + 1] = by;
    }
  const smooth = new Int16Array(field.length);
  const window: number[] = [];
  for (let row = 0; row < rows; row++)
    for (let col = 0; col < cols; col++)
      for (let c = 0; c < 2; c++) {
        window.length = 0;
        for (let j = Math.max(0, row - 1); j <= Math.min(rows - 1, row + 1); j++)
          for (let i = Math.max(0, col - 1); i <= Math.min(cols - 1, col + 1); i++)
            window.push(field[2 * (j * cols + i) + c]);
        window.sort((p, q) => p - q);
        smooth[2 * (row * cols + col) + c] = window[window.length >> 1];
      }
  return ({ x, y }) => {
    const col = Math.max(0, Math.min(cols - 1, Math.floor(x / BLOCK))),
      row = Math.max(0, Math.min(rows - 1, Math.floor(y / BLOCK)));
    const o = 2 * (row * cols + col);
    return { x: smooth[o], y: smooth[o + 1] };
  };
}

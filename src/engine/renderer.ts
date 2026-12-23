import type { BackdropMode, VectorMovie } from './types';
import { paletteAt, toPlayMovie } from './continuity';
import { player, type Coords } from './player';

export interface RenderOptions {
  interpolate: boolean;
  smoothCurves: boolean;
  wireframe: boolean;
  showVertices: boolean;
  crtScanlines: boolean;
  motionTrails: boolean;
  backdrop: BackdropMode;
  /** Optional clock in seconds for animated Spaceballs / Amiga copper bars. */
  clockSec: number;
}

/** Draws a movie at any fractional frame onto a 2D canvas, scaled to fill it. */
export function renderVectorFrame(
  ctx: CanvasRenderingContext2D,
  movie: VectorMovie,
  position: number,
  opts: RenderOptions,
): { contourCount: number; vertexCount: number } {
  const { width: cw, height: ch } = ctx.canvas;
  const scale = cw / movie.width;
  const palette = paletteAt(movie, position);
  const play = toPlayMovie(movie);

  drawBackdrop(ctx, cw, ch, palette, opts.backdrop, opts.clockSec);
  ctx.save();
  ctx.scale(scale, ch / movie.height);
  ctx.lineJoin = 'round';

  // Spaceballs-style chromatic echoes of the main shape.
  if (opts.motionTrails && movie.frames.length > 2) {
    const ghosts = [
      { offset: 1.4, alpha: 0.14, color: palette[2] ?? '#ff2d95' },
      { offset: 0.7, alpha: 0.24, color: palette[3] ?? '#5cf2ff' },
    ];
    for (const { offset, alpha, color } of ghosts) {
      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      ctx.beginPath();
      for (const s of player.shapesAt(play, position - offset, opts.interpolate))
        if (s.color === 1) trace(ctx, s.points, opts.smoothCurves);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  // Shapes arrive in painting order, so each colour is one run and one path.
  const shapes = player.shapesAt(play, position, opts.interpolate);
  let vertexCount = 0;
  for (let i = 0; i < shapes.length;) {
    const { color } = shapes[i];
    ctx.beginPath();
    for (; i < shapes.length && shapes[i].color === color; i++) {
      trace(ctx, shapes[i].points, opts.smoothCurves);
      vertexCount += shapes[i].points.length / 2;
    }
    if (opts.wireframe) {
      ctx.strokeStyle = palette[color] ?? '#ffffff';
      ctx.lineWidth = 1.2 / scale;
      ctx.stroke();
    } else {
      ctx.fillStyle = palette[color] ?? '#ffffff';
      ctx.fill();
    }
  }

  if (opts.showVertices) {
    const r = 3 / scale;
    ctx.lineWidth = 0.8 / scale;
    ctx.strokeStyle = 'rgba(92,242,255,0.7)';
    ctx.fillStyle = '#5cf2ff';
    ctx.beginPath();
    for (const s of shapes) trace(ctx, s.points, false);
    ctx.stroke();
    for (const { points } of shapes)
      for (let i = 0; i < points.length; i += 2) ctx.fillRect(points[i] - r / 2, points[i + 1] - r / 2, r, r);
  }
  ctx.restore();

  if (opts.crtScanlines) {
    ctx.save();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.22)';
    for (let y = 0; y < ch; y += 3) ctx.fillRect(0, y, cw, 1);
    ctx.restore();
  }
  return { contourCount: shapes.length, vertexCount };
}

function trace(ctx: CanvasRenderingContext2D, points: Coords, smooth: boolean) {
  if (points.length < 6) return;
  if (!smooth) {
    ctx.moveTo(points[0], points[1]);
    for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
  } else
    player.curve(points).forEach((c, i) => {
      if (!i) ctx.moveTo(c[0], c[1]);
      else if (c.length > 2) ctx.quadraticCurveTo(c[0], c[1], c[2], c[3]);
      else ctx.lineTo(c[0], c[1]);
    });
  ctx.closePath();
}

function drawBackdrop(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  palette: string[],
  mode: BackdropMode,
  clockSec: number,
) {
  const bg = palette[0] ?? '#120824';

  if (mode === 'transparent-alpha') {
    ctx.clearRect(0, 0, w, h);
    return;
  }

  if (mode === 'checker-transparent') {
    const cell = 16;
    for (let y = 0; y < h; y += cell) {
      for (let x = 0; x < w; x += cell) {
        ctx.fillStyle = ((x / cell + y / cell) & 1) === 0 ? '#1b1d26' : '#12141b';
        ctx.fillRect(x, y, cell, cell);
      }
    }
    return;
  }

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  if (mode === 'spaceballs-bars') {
    // Classic 9 Fingers oscillating diagonal/horizontal demoscene raster bands
    const accentA = palette[2] ?? '#ff2d95';
    const accentB = palette[3] ?? '#5cf2ff';
    ctx.save();
    for (let i = 0; i < 6; i++) {
      const y = h * (0.18 + 0.64 * (0.5 + 0.5 * Math.sin(clockSec * 1.4 + i * 0.95)));
      const barH = h * (0.045 + 0.015 * Math.sin(clockSec * 2.1 + i));
      const grad = ctx.createLinearGradient(0, y - barH, 0, y + barH);
      const col = i % 2 === 0 ? accentA : accentB;
      grad.addColorStop(0, 'transparent');
      grad.addColorStop(0.5, col);
      grad.addColorStop(1, 'transparent');
      ctx.globalAlpha = 0.24;
      ctx.fillStyle = grad;
      ctx.fillRect(0, y - barH, w, barH * 2);
    }
    ctx.restore();
  } else if (mode === 'amiga-copper') {
    // Classic Amiga Copper horizon gradient + subtle perspective grid
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, bg);
    grad.addColorStop(0.52, '#241038');
    grad.addColorStop(0.58, palette[2] ?? '#ff2a85');
    grad.addColorStop(0.64, '#180c2c');
    grad.addColorStop(1, bg);
    ctx.save();
    ctx.globalAlpha = 0.65;
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Subtle moving horizontal horizon lines
    ctx.strokeStyle = palette[1] ?? '#00f0ff';
    ctx.globalAlpha = 0.16;
    ctx.lineWidth = 1;
    const horizon = h * 0.58;
    for (let i = 0; i < 10; i++) {
      const p = (i + ((clockSec * 1.6) % 1)) / 10;
      const y = horizon + p * p * (h - horizon);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }
    ctx.restore();
  }
}

import type { BackdropMode, Point, VectorMovie } from './types';
import { evaluateMovieAtFrame, type InterpolatedContour } from './continuity';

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

/**
 * Renders a VectorMovie at any continuous fractional frame onto a Canvas2D context.
 * Uses `evenodd` fill-rule per color band (matching Amiga Blitter XOR area fill!).
 */
export function renderVectorFrame(
  ctx: CanvasRenderingContext2D,
  movie: VectorMovie,
  frameFloat: number,
  opts: RenderOptions,
): { contourCount: number; vertexCount: number } {
  const cw = ctx.canvas.width;
  const ch = ctx.canvas.height;
  const scaleX = cw / movie.width;
  const scaleY = ch / movie.height;

  // 1. Backdrop
  drawBackdrop(ctx, cw, ch, movie.palette, opts.backdrop, opts.clockSec);

  ctx.save();
  ctx.scale(scaleX, scaleY);

  // 2. Optional Spaceballs-style chromatic echo / motion trails
  if (opts.motionTrails && movie.frames.length > 2) {
    const ghosts = [
      { offset: -1.4, alpha: 0.14, color: movie.palette[2] ?? '#ff2d95' },
      { offset: -0.7, alpha: 0.24, color: movie.palette[3] ?? '#5cf2ff' },
    ];
    for (const g of ghosts) {
      const ghostContours = evaluateMovieAtFrame(movie, frameFloat + g.offset, opts.interpolate);
      ctx.save();
      ctx.globalAlpha = g.alpha;
      ctx.fillStyle = g.color;
      ctx.beginPath();
      for (const c of ghostContours) {
        if (c.colorIndex === 1) tracePolygon(ctx, c.points, opts.smoothCurves);
      }
      ctx.fill('evenodd');
      ctx.restore();
    }
  }

  // 3. Main interpolated contours grouped by color band (painter's order)
  const active = evaluateMovieAtFrame(movie, frameFloat, opts.interpolate);
  const maxColor = movie.palette.length - 1;
  let totalVerts = 0;

  for (let colorIdx = 1; colorIdx <= maxColor; colorIdx++) {
    const bandContours = active.filter((c) => c.colorIndex === colorIdx);
    if (bandContours.length === 0) continue;

    // Separate full-opacity contours (drawn together in one evenodd path so holes punch cleanly!)
    // from fading appearing/disappearing tracks
    const solidContours: InterpolatedContour[] = [];
    const fadingContours: InterpolatedContour[] = [];
    for (const c of bandContours) {
      totalVerts += c.points.length;
      if (c.opacity >= 0.99) solidContours.push(c);
      else fadingContours.push(c);
    }

    const fillColor = movie.palette[colorIdx] ?? '#ffffff';

    if (solidContours.length > 0) {
      ctx.beginPath();
      for (const c of solidContours) {
        tracePolygon(ctx, c.points, opts.smoothCurves);
      }
      if (!opts.wireframe) {
        ctx.fillStyle = fillColor;
        ctx.fill('evenodd');
        // Seal sub-pixel anti-aliasing seams between adjacent disjoint color regions!
        if (maxColor > 1) {
          ctx.strokeStyle = fillColor;
          ctx.lineWidth = Math.max(0.65, 1.0 / Math.min(scaleX, scaleY));
          ctx.lineJoin = 'round';
          ctx.stroke();
        }
      } else {
        ctx.strokeStyle = fillColor;
        ctx.lineWidth = Math.max(0.8, 1.2 / scaleX);
        ctx.stroke();
      }
    }

    for (const c of fadingContours) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, c.opacity));
      ctx.beginPath();
      tracePolygon(ctx, c.points, opts.smoothCurves);
      if (!opts.wireframe) {
        ctx.fillStyle = fillColor;
        ctx.fill('evenodd');
      } else {
        ctx.strokeStyle = fillColor;
        ctx.lineWidth = Math.max(0.8, 1.2 / scaleX);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  // 4. Optional vertex + wireframe inspection overlay
  if (opts.showVertices) {
    const r = Math.max(1.2, 2.0 / scaleX);
    ctx.lineWidth = Math.max(0.5, 0.8 / scaleX);
    for (const c of active) {
      ctx.strokeStyle = c.isHole ? 'rgba(255,80,120,0.85)' : 'rgba(92,242,255,0.75)';
      ctx.beginPath();
      tracePolygon(ctx, c.points, false);
      ctx.stroke();

      ctx.fillStyle = c.isHole ? '#ff4d79' : '#5cf2ff';
      for (let i = 0; i < c.points.length; i++) {
        const p = c.points[i];
        ctx.fillRect(p.x - r * 0.5, p.y - r * 0.5, r, r);
      }
    }
  }

  ctx.restore();

  // 5. Optional subtle Amiga CRT scanlines
  if (opts.crtScanlines) {
    ctx.save();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.22)';
    for (let y = 0; y < ch; y += 3) {
      ctx.fillRect(0, y, cw, 1);
    }
    ctx.restore();
  }

  return { contourCount: active.length, vertexCount: totalVerts };
}

function tracePolygon(ctx: CanvasRenderingContext2D, pts: Point[], smooth: boolean) {
  const n = pts.length;
  if (n < 3) return;
  if (!smooth) {
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < n; i++) {
      ctx.lineTo(pts[i].x, pts[i].y);
    }
    ctx.closePath();
    return;
  }

  // Smooth closed quadratic midpoint spline (stays tight to polygon silhouette, zero overshoot!)
  const last = pts[n - 1];
  ctx.moveTo((last.x + pts[0].x) * 0.5, (last.y + pts[0].y) * 0.5);
  for (let i = 0; i < n; i++) {
    const curr = pts[i];
    const next = pts[(i + 1) % n];
    const midX = (curr.x + next.x) * 0.5;
    const midY = (curr.y + next.y) * 0.5;
    ctx.quadraticCurveTo(curr.x, curr.y, midX, midY);
  }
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
      const p = ((i + (clockSec * 1.6) % 1) / 10);
      const y = horizon + p * p * (h - horizon);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }
    ctx.restore();
  }
}

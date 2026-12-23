// Scores the vector pipeline against real footage. Needs ffmpeg on PATH.
//   npm run bench                         every clip, default settings
//   npm run bench -- --clip dancer --set bands=16,fps=20
//   npm run bench -- --preset faithful --png out/     also writes side-by-side PNGs
//   npm run bench -- --extra cat@/path/cat.mp4@0@2    add clips as name@file@start@seconds
//   npm run bench -- --engine ../other/src/engine     score another checkout
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'vite';

const args = {};
for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i].slice(2)] = process.argv[i + 1];
const root = path.resolve(import.meta.dirname, '..');
const engine = path.resolve(args.engine ?? path.join(root, 'src/engine')).replaceAll('\\', '/');
const sample = path.join(root, 'input/test.mp4');
const CLIPS = {
  arm: [sample, 40, 2],
  hands: [sample, 74, 2],
  dancer: [sample, 106, 2],
  walk: [sample, 128, 2],
  equalizer: [sample, 144, 2],
  flash: [sample, 110, 2],
  cuts: [sample, 57, 4],
  ...Object.fromEntries(
    (args.extra?.split(',') ?? []).map((item) => {
      const [name, file, start = 0, seconds = 2] = item.split('@');
      return [name, [file, Number(start), Number(seconds)]];
    }),
  ),
};
const SS = 3; // supersampling, so sub-pixel edge placement counts

function decode(file, start, frames, fps, w, h) {
  // Decoded frames are cached so parameter sweeps only pay for ffmpeg once.
  const key = createHash('sha1').update([file, start, frames, fps, w, h].join()).digest('hex');
  const cached = path.join(os.tmpdir(), '9fingers-bench', key);
  const raw = fs.existsSync(cached)
    ? fs.readFileSync(cached)
    : execFileSync(
        'ffmpeg',
        ['-loglevel', 'error', '-ss', start, '-i', file, '-vf', `fps=${fps},scale=${w}:${h}:flags=area`]
          .concat(['-frames:v', frames, '-pix_fmt', 'rgba', '-f', 'rawvideo', '-'])
          .map(String),
        { maxBuffer: 2 ** 31 - 1 },
      );
  if (!fs.existsSync(cached)) {
    fs.mkdirSync(path.dirname(cached), { recursive: true });
    fs.writeFileSync(cached, raw);
  }
  const size = w * h * 4;
  return Array.from({ length: Math.floor(raw.length / size) }, (_, i) => ({
    width: w,
    height: h,
    data: new Uint8ClampedArray(raw.subarray(i * size, (i + 1) * size)),
  }));
}
function size(file) {
  const cached = path.join(os.tmpdir(), '9fingers-bench', createHash('sha1').update(file).digest('hex'));
  if (!fs.existsSync(cached)) {
    const args = ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height'];
    fs.mkdirSync(path.dirname(cached), { recursive: true });
    fs.writeFileSync(cached, execFileSync('ffprobe', [...args, '-of', 'csv=p=0', file]));
  }
  return fs.readFileSync(cached, 'utf8').split(',').map(Number);
}
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
function paint(rasterize, contours, palette, w, h, scale = SS) {
  const big = contours
    .filter((c) => (c.opacity ?? 1) >= 0.5)
    .map((c) => ({ ...c, points: c.points.map((p) => ({ x: p.x * scale, y: p.y * scale })) }));
  const labels = rasterize(big, w * scale, h * scale);
  const colors = palette.map(rgb);
  return { labels, colors };
}
function score(source, { labels, colors }) {
  const { width: w, height: h, data } = source;
  let sum = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const c = [0, 0, 0];
      for (let j = 0; j < SS; j++)
        for (let i = 0; i < SS; i++) {
          const v = colors[labels[(y * SS + j) * w * SS + x * SS + i]];
          for (let k = 0; k < 3; k++) c[k] += v[k];
        }
      for (let k = 0; k < 3; k++) sum += (c[k] / SS ** 2 - data[4 * (y * w + x) + k]) ** 2;
    }
  return sum / (3 * w * h);
}
function writePng(file, rgbBuffer, w, h) {
  execFileSync(
    'ffmpeg',
    ['-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${w}x${h}`, '-i', '-', file],
    { input: rgbBuffer },
  );
}

const server = await createServer({
  root,
  configFile: false,
  logLevel: 'error',
  server: { middlewareMode: true, fs: { strict: false }, watch: null, ws: false },
  appType: 'custom',
});
try {
  const load = (name) => server.ssrLoadModule(`/@fs/${engine}/${name}.ts`);
  const { runVectorPipeline } = await load('pipeline');
  const { rasterize } = await load('quality');
  const { evaluateMovieAtFrame, paletteAt } = await load('continuity');
  const { DEFAULT_SETTINGS, STUDIO_PRESETS } = await load('palettes');
  const preset = STUDIO_PRESETS.find((p) => p.id === args.preset)?.patch ?? {};
  const set = Object.fromEntries(
    (args.set ? args.set.split(',') : []).map((kv) => {
      const [k, v] = kv.split('=');
      return [k, Number.isNaN(Number(v)) ? v : Number(v)];
    }),
  );
  const rows = [];
  for (const [name, [file, start, dur]] of Object.entries(CLIPS)) {
    if (args.clip && !args.clip.split(',').includes(name)) continue;
    const s = { ...DEFAULT_SETTINGS, ...preset, ...set };
    const probe = size(file);
    const k = s.maxDimension / Math.max(...probe);
    s.width = Math.round((probe[0] * k) / 2) * 2;
    s.height = Math.round((probe[1] * k) / 2) * 2;
    // Decode at twice the vector rate. The pipeline only ever sees every other frame.
    const all = decode(file, start, dur * s.fps * 2, s.fps * 2, s.width, s.height);
    const input = all
      .filter((_, i) => i % 2 === 0)
      .map((imageData, index) => ({ index, time: index / s.fps, imageData }));
    const t0 = performance.now();
    const { movie, stats } = await runVectorPipeline(input, s);
    const ms = performance.now() - t0;
    const pal = (f) => paletteAt?.(movie, f) ?? movie.palette;
    let key = 0,
      mid = 0,
      hold = 0,
      still = 0,
      flick = 0,
      born = 0,
      total = 0,
      previous;
    movie.frames.forEach((f, i) => {
      const drawn = paint(rasterize, f.contours, pal(i), s.width, s.height);
      key += score(input[i].imageData, drawn);
      if (all[2 * i + 1] && i + 1 < movie.frames.length) {
        const between = evaluateMovieAtFrame(movie, i + 0.49, true);
        mid += score(all[2 * i + 1], paint(rasterize, between, pal(i), s.width, s.height));
        hold += score(all[2 * i + 1], drawn);
      }
      if (previous) {
        const a = input[i - 1].imageData.data,
          b = input[i].imageData.data;
        for (let p = 0; p < s.width * s.height; p++) {
          let d = 0;
          for (let c = 0; c < 3; c++) d += Math.abs(a[4 * p + c] - b[4 * p + c]);
          if (d >= 12) continue;
          still++;
          const at = SS * SS * s.width * Math.floor(p / s.width) + SS * (p % s.width) + SS * s.width + 1;
          const u = previous.colors[previous.labels[at]],
            v = drawn.colors[drawn.labels[at]];
          if (Math.abs(u[0] - v[0]) + Math.abs(u[1] - v[1]) + Math.abs(u[2] - v[2]) > 6) flick++;
        }
        const ids = new Set(movie.frames[i - 1].contours.map((c) => c.trackId));
        for (const c of f.contours) {
          total++;
          if (!ids.has(c.trackId)) born++;
        }
      }
      previous = drawn;
      if (args.png && i === Math.floor(movie.frames.length / 2)) {
        const z = 3,
          W = s.width * z,
          H = s.height * z;
        const { labels, colors } = paint(rasterize, f.contours, pal(i), s.width, s.height, z);
        const out = Buffer.alloc(W * 2 * H * 3);
        for (let y = 0; y < H; y++)
          for (let x = 0; x < W; x++) {
            const src = 4 * (Math.floor(y / z) * s.width + Math.floor(x / z));
            for (let c = 0; c < 3; c++) {
              out[3 * (y * W * 2 + x) + c] = input[i].imageData.data[src + c];
              out[3 * (y * W * 2 + W + x) + c] = colors[labels[y * W + x]][c];
            }
          }
        fs.mkdirSync(args.png, { recursive: true });
        writePng(path.join(args.png, name + '.png'), out, W * 2, H);
      }
    });
    const n = movie.frames.length;
    rows.push({
      clip: name,
      rmse: +Math.sqrt(key / n).toFixed(2),
      midRmse: +Math.sqrt(mid / Math.max(1, n - 1)).toFixed(2),
      holdRmse: +Math.sqrt(hold / Math.max(1, n - 1)).toFixed(2),
      'flicker%': +((100 * flick) / Math.max(1, still)).toFixed(2),
      'born%': +((100 * born) / Math.max(1, total)).toFixed(1),
      'KB/s': +(stats.binaryCompressedBytes / 1024 / (n / s.fps)).toFixed(2),
      verts: Math.round(stats.avgVerticesPerFrame),
      shapes: Math.round(stats.totalContours / n),
      'ms/frame': Math.round(ms / n),
    });
  }
  const mean = { clip: 'MEAN' };
  for (const k of Object.keys(rows[0]).slice(1))
    mean[k] = +(rows.reduce((v, r) => v + r[k], 0) / rows.length).toFixed(2);
  console.table([...rows, mean]);
} finally {
  await server.close();
}

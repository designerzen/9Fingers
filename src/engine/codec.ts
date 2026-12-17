import type { CompressionStats, Contour, Point, VectorFrame, VectorMovie } from './types';
import { buildContour } from './vectorizer';

const MAGIC_RAW = [0x39, 0x46, 0x56, 0x31]; // "9FV1"
const MAGIC_GZ = [0x39, 0x46, 0x47, 0x5a]; // "9FGZ"

class ByteWriter {
  private buf: Uint8Array;
  private len = 0;

  constructor(initialCap = 4096) {
    this.buf = new Uint8Array(initialCap);
  }

  private ensure(extra: number) {
    if (this.len + extra <= this.buf.length) return;
    let cap = this.buf.length * 2;
    while (cap < this.len + extra) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
  }

  u8(v: number) {
    this.ensure(1);
    this.buf[this.len++] = v & 0xff;
  }

  u16(v: number) {
    this.ensure(2);
    this.buf[this.len++] = v & 0xff;
    this.buf[this.len++] = (v >>> 8) & 0xff;
  }

  uvarint(v: number) {
    let n = Math.max(0, Math.round(v)) >>> 0;
    this.ensure(5);
    while (n >= 0x80) {
      this.buf[this.len++] = (n & 0x7f) | 0x80;
      n >>>= 7;
    }
    this.buf[this.len++] = n & 0x7f;
  }

  /** ZigZag-encoded signed varint: 0->0, -1->1, 1->2, -2->3, 2->4 ... */
  svarint(v: number) {
    const i = Math.round(v) | 0;
    const zz = ((i << 1) ^ (i >> 31)) >>> 0;
    this.uvarint(zz);
  }

  toUint8Array(): Uint8Array {
    return this.buf.slice(0, this.len);
  }
}

class ByteReader {
  private pos = 0;
  constructor(private readonly buf: Uint8Array) {}

  u8(): number {
    if (this.pos >= this.buf.length) throw new Error('Unexpected EOF reading .9f stream');
    return this.buf[this.pos++];
  }

  u16(): number {
    const lo = this.u8();
    const hi = this.u8();
    return lo | (hi << 8);
  }

  uvarint(): number {
    let shift = 0;
    let res = 0;
    while (true) {
      const b = this.u8();
      res |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) return res >>> 0;
      shift += 7;
      if (shift > 35) throw new Error('Malformed varint in .9f stream');
    }
  }

  svarint(): number {
    const zz = this.uvarint();
    return (zz >>> 1) ^ -(zz & 1);
  }
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2] : clean;
  const num = parseInt(full, 16) || 0;
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
}

/**
 * Encodes a VectorMovie into the compact raw binary `9FV1` format
 * using spatial perimeter deltas (I-frames) and temporal track deltas (P-frames).
 */
export function encode9FRaw(movie: VectorMovie): Uint8Array {
  const w = new ByteWriter();
  // V2 adds six-bit colours and a zero-length escape for reference tracks.
  const v2 = movie.version >= 2 || movie.palette.length > 16;
  for (const m of MAGIC_RAW.slice(0, 3)) w.u8(m);
  w.u8(v2 ? 0x32 : 0x31);

  w.u16(movie.width);
  w.u16(movie.height);
  w.u16(Math.round(movie.fps * 100));
  w.u8(movie.quantScale || 1);

  if (movie.palette.length > 64) throw new Error('Maximum palette size is 64');
  const pal = movie.palette;
  w.u8(pal.length);
  for (const hex of pal) {
    const [r, g, b] = hexToRgb(hex);
    w.u8(r);
    w.u8(g);
    w.u8(b);
  }

  w.uvarint(movie.frames.length);

  let prevTrackMap = new Map<number, Point[]>();

  for (let fi = 0; fi < movie.frames.length; fi++) {
    const frame = movie.frames[fi];
    const isKey = fi === 0 || frame.isKeyframe;
    w.u8(isKey ? 1 : 0);
    w.uvarint(frame.contours.length);

    const currTrackMap = new Map<number, Point[]>();

    for (const c of frame.contours) {
      if (v2 && !c.points.length) throw Error('Empty contour cannot be encoded');
      const prevPts = !isKey ? prevTrackMap.get(c.trackId) : undefined;
      const sameCount = prevPts && prevPts.length === c.points.length;
      const unchanged =
        v2 && sameCount && c.points.every((p, i) => p.x === prevPts[i].x && p.y === prevPts[i].y);
      const resize =
        v2 &&
        prevPts?.length &&
        !sameCount &&
        c.points.length >= 3 &&
        Math.abs(prevPts.length - c.points.length) <= prevPts.length * 0.25 &&
        c.points.every((p, i) => {
          const q = prevPts[Math.floor((i * prevPts.length) / c.points.length)];
          return Math.abs(q.x - p.x) < 32 && Math.abs(q.y - p.y) < 32;
        });
      const canTemporalDelta = sameCount && !unchanged;

      const meta =
        (c.colorIndex & 0x0f) |
        ((c.colorIndex & 48) << 2) |
        (c.isHole ? 0x10 : 0) |
        (canTemporalDelta ? 0x20 : 0);
      w.u8(meta);
      w.uvarint(c.trackId);

      const pts = c.points;
      if (prevPts && (unchanged || resize)) {
        w.uvarint(0);
        w.uvarint(unchanged ? 0 : pts.length);
        if (!unchanged)
          for (let i = 0; i < pts.length; i++) {
            const q = prevPts[Math.floor((i * prevPts.length) / pts.length)];
            w.svarint(Math.round(pts[i].x) - Math.round(q.x));
            w.svarint(Math.round(pts[i].y) - Math.round(q.y));
          }
      } else if (canTemporalDelta && prevPts) {
        for (let i = 0; i < pts.length; i++) {
          w.svarint(Math.round(pts[i].x) - Math.round(prevPts[i].x));
          w.svarint(Math.round(pts[i].y) - Math.round(prevPts[i].y));
        }
      } else {
        w.uvarint(pts.length);
        if (pts.length > 0) {
          let px = Math.round(pts[0].x);
          let py = Math.round(pts[0].y);
          w.uvarint(Math.max(0, px));
          w.uvarint(Math.max(0, py));
          for (let i = 1; i < pts.length; i++) {
            const cx = Math.round(pts[i].x);
            const cy = Math.round(pts[i].y);
            w.svarint(cx - px);
            w.svarint(cy - py);
            px = cx;
            py = cy;
          }
        }
      }

      currTrackMap.set(c.trackId, pts);
    }

    prevTrackMap = currTrackMap;
  }

  return w.toUint8Array();
}

/**
 * Decodes an uncompressed `9FV1` binary payload back into a VectorMovie.
 */
export function decode9FRaw(bytes: Uint8Array): VectorMovie {
  if (
    bytes.length < 12 ||
    bytes[0] !== MAGIC_RAW[0] ||
    bytes[1] !== MAGIC_RAW[1] ||
    bytes[2] !== MAGIC_RAW[2] ||
    (bytes[3] !== MAGIC_RAW[3] && bytes[3] !== 0x32)
  ) {
    throw new Error('Invalid .9f file: missing 9FV1 or 9FV2 header');
  }

  const version = bytes[3] === 0x32 ? 2 : 1;
  const r = new ByteReader(bytes.subarray(4));
  const width = r.u16();
  const height = r.u16();
  const fps = r.u16() / 100;
  const quantScale = r.u8() || 1;
  const palLen = r.u8();
  if (!palLen || palLen > 64) throw Error('Invalid palette length');

  const palette: string[] = [];
  for (let i = 0; i < palLen; i++) {
    palette.push(rgbToHex(r.u8(), r.u8(), r.u8()));
  }

  const frameCount = r.uvarint();
  const frames: VectorFrame[] = [];
  let prevTrackMap = new Map<number, Point[]>();

  for (let fi = 0; fi < frameCount; fi++) {
    const flags = r.u8();
    const isKeyframe = (flags & 1) !== 0;
    const contourCount = r.uvarint();
    const contours: Contour[] = [];
    const currTrackMap = new Map<number, Point[]>();

    for (let ci = 0; ci < contourCount; ci++) {
      const meta = r.u8();
      const colorIndex = (meta & 0x0f) | ((meta >> 2) & 48);
      const isHole = (meta & 0x10) !== 0;
      const isTemporalDelta = (meta & 0x20) !== 0;
      const trackId = r.uvarint();

      let pts: Point[];
      if (isTemporalDelta) {
        const prevPts = prevTrackMap.get(trackId);
        if (!prevPts) throw new Error(`Missing temporal reference track ${trackId} at frame ${fi}`);
        pts = new Array(prevPts.length);
        for (let i = 0; i < prevPts.length; i++) {
          const dx = r.svarint();
          const dy = r.svarint();
          pts[i] = { x: prevPts[i].x + dx, y: prevPts[i].y + dy };
        }
      } else {
        const n = r.uvarint();
        if (version === 2 && n === 0) {
          const ref = prevTrackMap.get(trackId);
          if (!ref?.length || isKeyframe) throw Error('Missing reference geometry');
          const count = r.uvarint();
          pts = count ? [] : ref.map((p) => ({ ...p }));
          for (let i = 0; i < count; i++) {
            const q = ref[Math.floor((i * ref.length) / count)];
            pts.push({ x: q.x + r.svarint(), y: q.y + r.svarint() });
          }
        } else {
          pts = new Array(n);
        }
        if (n > 0) {
          let x = r.uvarint();
          let y = r.uvarint();
          pts[0] = { x, y };
          for (let i = 1; i < n; i++) {
            x += r.svarint();
            y += r.svarint();
            pts[i] = { x, y };
          }
        }
      }

      const contour = buildContour(pts, colorIndex);
      contour.trackId = trackId;
      contour.isHole = isHole;
      contours.push(contour);
      currTrackMap.set(trackId, pts);
    }

    prevTrackMap = currTrackMap;
    frames.push({
      index: fi,
      time: fps > 0 ? fi / fps : 0,
      isKeyframe,
      contours,
    });
  }

  return {
    version,
    width,
    height,
    fps,
    palette,
    quantScale,
    frames,
  };
}

/**
 * Encodes a VectorMovie into a gzip-compressed `.9f` file (`9FGZ` magic + gzip stream).
 */
export async function encode9FCompressed(movie: VectorMovie): Promise<Uint8Array> {
  const raw = encode9FRaw(movie);
  if (typeof CompressionStream === 'undefined') {
    return raw;
  }
  const gz = await gzipCompress(raw);
  const out = new Uint8Array(4 + gz.length);
  out.set(MAGIC_GZ, 0);
  out.set(gz, 4);
  return out;
}

/**
 * Decodes either a compressed (`9FGZ`) or uncompressed (`9FV1`) `.9f` file.
 */
export async function decode9F(bytes: Uint8Array): Promise<VectorMovie> {
  if (
    bytes.length >= 4 &&
    bytes[0] === MAGIC_GZ[0] &&
    bytes[1] === MAGIC_GZ[1] &&
    bytes[2] === MAGIC_GZ[2] &&
    bytes[3] === MAGIC_GZ[3]
  ) {
    const raw = await gzipDecompress(bytes.subarray(4));
    return decode9FRaw(raw);
  }
  return decode9FRaw(bytes);
}

async function gzipCompress(data: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('gzip');
  const writer = cs.writable.getWriter();
  writer.write(new Uint8Array(data));
  writer.close();
  return readAllStream(cs.readable);
}

async function gzipDecompress(data: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  writer.write(new Uint8Array(data));
  writer.close();
  return readAllStream(ds.readable);
}

async function readAllStream(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.length;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/**
 * Computes comprehensive compression stats comparing our `.9f` format against
 * the legacy approach of storing independent frame-by-frame SVGs.
 */
export async function computeCompressionStats(movie: VectorMovie): Promise<{
  stats: CompressionStats;
  rawBinary: Uint8Array;
  compressedBinary: Uint8Array;
}> {
  const rawBinary = encode9FRaw(movie);
  const compressedBinary = await encode9FCompressed(movie);

  let totalContours = 0;
  let totalVertices = 0;
  let rawSvgBytes = 0;

  for (const frame of movie.frames) {
    // Realistic estimate of standalone per-frame SVG XML size (headers + paths + coordinates)
    let frameBytes = 140; // <svg ...><rect .../></svg>
    for (const c of frame.contours) {
      totalContours++;
      totalVertices += c.points.length;
      // Each vertex in standard SVG path XML: "L123.4 56.7 " (~11 bytes) + <path ...> wrapper (~45 bytes)
      frameBytes += 48 + c.points.length * 10;
    }
    rawSvgBytes += frameBytes;
  }

  const duration = Math.max(0.05, movie.frames.length / Math.max(1, movie.fps));
  const bytesPerSecond = compressedBinary.length / duration;
  const AMIGA_FLOPPY_BYTES = 880 * 1024; // 880 KB Amiga DD floppy disk!

  return {
    rawBinary,
    compressedBinary,
    stats: {
      frameCount: movie.frames.length,
      totalContours,
      totalVertices,
      avgVerticesPerFrame: movie.frames.length > 0 ? totalVertices / movie.frames.length : 0,
      rawSvgBytes,
      binaryUncompressedBytes: rawBinary.length,
      binaryCompressedBytes: compressedBinary.length,
      bytesPerSecond,
      ratioVsRawSvg: compressedBinary.length > 0 ? rawSvgBytes / compressedBinary.length : 1,
      amigaFloppySeconds: bytesPerSecond > 0 ? AMIGA_FLOPPY_BYTES / bytesPerSecond : 0,
    },
  };
}

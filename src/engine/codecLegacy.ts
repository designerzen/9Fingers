import type { Contour, Point, VectorFrame, VectorMovie } from './types';
import { rgbToHex } from './color';
import { buildContour } from './vectorizer';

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

/**
 * Decodes the byte-aligned `9FV1` and `9FV2` streams written by earlier releases.
 */
export function decodeLegacy(bytes: Uint8Array): VectorMovie {
  if (
    bytes.length < 12 ||
    String.fromCharCode(...bytes.subarray(0, 3)) !== '9FV' ||
    (bytes[3] !== 0x31 && bytes[3] !== 0x32)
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

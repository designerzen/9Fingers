import type { Contour, Point, VectorFrame, VectorMovie } from './types';
import { encode9F } from './codec';
import { paletteAt } from './continuity';
import { createPlayer, player } from './player';

function toBase64(bytes: Uint8Array): string {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

const open = ({ width, height }: VectorMovie, size = true) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}"` +
  (size ? ` width="${width * 2}" height="${height * 2}">` : '>');

/**
 * One self-contained SVG that plays the whole movie. It carries the .9f stream
 * and the same decoder and in-betweener the studio uses. Scripts only run when
 * the file is opened directly or embedded with <object> or <iframe>.
 */
export function exportStandaloneAnimatedSvg(
  movie: VectorMovie,
  options: { smoothCurves?: boolean; interpolate?: boolean } = {},
): string {
  const data = encode9F(movie);
  const { smoothCurves = false, interpolate = true } = options;
  const script = `
const P=(${createPlayer.toString()})();
const M=P.decode(Uint8Array.from(atob("${toBase64(data)}"),c=>c.charCodeAt(0)));
const N="http://www.w3.org/2000/svg",G=document.getElementById("nf"),B=document.getElementById("bg"),E=[];
let shown=-1;
function draw(at){
  const frame=Math.floor(at)%M.frames.length,palette=M.frames[frame].palette,d=[];
  if(frame!==shown){
    shown=frame;
    B.setAttribute("fill",palette[0]);
    palette.forEach((color,i)=>{
      if(!i)return;
      if(!E[i])E[i]=G.appendChild(document.createElementNS(N,"path"));
      E[i].setAttribute("fill",color);
    });
  }
  for(const s of P.shapesAt(M,at,${Boolean(interpolate)}))d[s.color]=(d[s.color]||"")+P.pathData(s.points,${Boolean(smoothCurves)});
  E.forEach((e,i)=>e.setAttribute("d",d[i]||""));
}
const start=performance.now();
(function tick(now){
  draw(Math.max(0,now-start)/1000*M.fps);
  if(M.frames.length>1)requestAnimationFrame(tick);
})(start);`.replaceAll(']]>', ']] >'); // Minified code can contain the CDATA terminator.
  return [
    open(movie),
    `<!-- 9Fingers Studio | ${movie.frames.length} frames at ${movie.fps} fps | ${data.length} bytes of vector data -->`,
    `<rect id="bg" width="100%" height="100%" fill="${paletteAt(movie, 0)[0]}"/>`,
    `<g id="nf"/>`,
    `<script><![CDATA[${script}]]></script>`,
    `</svg>`,
  ].join('\n');
}

/** Path data at full coordinate precision. */
const outline = (points: Point[], smooth = false) =>
  player.pathData(
    points.flatMap((p) => [p.x, p.y]),
    smooth,
    2,
  );

/**
 * A script-free animated SVG that also plays inside <img>. Declarative
 * animation needs the same vertex count in every step, so each track gets one
 * slot per vertex it ever had. A vertex waits on its neighbour while it is not
 * in use, which keeps every keyframe exact.
 */
export function exportPureSmilSvg(movie: VectorMovie): string {
  const count = movie.frames.length;
  const seconds = Math.max(0.1, count / Math.max(1, movie.fps));
  const paths: string[] = [];
  const cuts = movie.frames.flatMap((f, i) => (!i || f.isKeyframe ? [i] : []));
  const time = (frame: number) => String(+Math.max(0, Math.min(1, frame / count)).toFixed(5));
  cuts.forEach((start, s) => {
    const end = cuts[s + 1] ?? count;
    const palette = paletteAt(movie, start);
    for (const group of groupTracks(movie.frames, start, end)) {
      const fill = palette[group.color];
      const { first, steps } = group;
      if (count === 1) {
        paths.push(`<path fill="${fill}" d="${steps[0]}"/>`);
        continue;
      }
      const times: string[] = [],
        values: string[] = [];
      const add = (at: number, value: string) => {
        times.push(time(at));
        values.push(value);
      };
      const last = first + steps.length - 1;
      const empty = group.empty;
      // Appear and vanish halfway between frames, except at a cut.
      const from = first === start ? start : first - 0.5;
      const to = last === end - 1 ? end : last + 0.5;
      if (from > 0) {
        add(0, empty);
        add(from, empty);
      }
      if (from !== first) add(from, steps[0]);
      steps.forEach((d, k) => add(first + k, d));
      add(to, steps[steps.length - 1]);
      if (to < count) {
        add(to, empty);
        add(count, empty);
      }
      paths.push(
        `<path fill="${fill}"><animate attributeName="d" dur="${seconds.toFixed(3)}s" repeatCount="indefinite" ` +
          `keyTimes="${times.join(';')}" values="${values.join(';')}"/></path>`,
      );
    }
  });
  const backs = cuts.map((i) => paletteAt(movie, i)[0]);
  const fade =
    backs.length > 1
      ? `<animate attributeName="fill" calcMode="discrete" dur="${seconds.toFixed(3)}s" repeatCount="indefinite" ` +
        `keyTimes="${cuts.map(time).join(';')}" values="${backs.join(';')}"/>`
      : '';
  return [
    open(movie),
    `<rect width="100%" height="100%" fill="${paletteAt(movie, 0)[0]}">${fade}</rect>`,
    ...paths,
    `</svg>`,
  ].join('\n');
}

interface TrackGroup {
  color: number;
  /** First frame any member appears in. */
  first: number;
  /** Path data for each frame from `first` on. */
  steps: string[];
  /** The same path collapsed to nothing. */
  empty: string;
}

/** Bundles each shape with its holes, because a hole only cuts through its own path. */
function groupTracks(frames: VectorFrame[], start: number, end: number): TrackGroup[] {
  const root = new Map<number, number>();
  const find = (id: number): number => {
    const up = root.get(id) ?? id;
    return up === id ? id : find(up);
  };
  const color = new Map<number, number>();
  const life = new Map<number, Contour[]>();
  for (let f = start; f < end; f++) {
    for (const c of frames[f].contours) {
      color.set(c.trackId, c.colorIndex);
      if (!life.has(c.trackId)) life.set(c.trackId, []);
      life.get(c.trackId)![f - start] = c;
      if (!c.isHole) continue;
      // Simplifying can push a corner of a hole just outside its owner, so go by most corners.
      let owner: Contour | undefined,
        most = 0;
      for (const o of frames[f].contours) {
        if (o.isHole || o.colorIndex !== c.colorIndex) continue;
        const inside = c.points.filter((p) => contains(o, p)).length;
        if (inside > most || (inside && inside === most && o.area < owner!.area)) {
          owner = o;
          most = inside;
        }
      }
      if (owner) root.set(find(c.trackId), find(owner.trackId));
    }
  }
  const members = new Map<number, number[]>();
  for (const id of life.keys()) {
    const r = find(id);
    members.set(r, [...(members.get(r) ?? []), id]);
  }
  return [...members.values()]
    .map((ids) => {
      const tracks = ids.map((id) => slots(life.get(id)!));
      const first = Math.min(...tracks.map((t) => t.first)),
        last = Math.max(...tracks.map((t) => t.first + t.steps.length - 1));
      const steps: string[] = [];
      for (let k = first; k <= last; k++)
        steps.push(
          tracks
            .map(({ first: f, steps: s }) => outline(s[k - f] ?? collapse(k < f ? s[0] : s[s.length - 1])))
            .join(''),
        );
      const empty = tracks.map((t) => outline(collapse(t.steps[0]))).join('');
      return { color: color.get(ids[0])!, first: first + start, steps, empty };
    })
    .sort((a, b) => a.color - b.color);
}

const collapse = (points: Point[]) => points.map(() => points[0]);

function contains({ points }: Contour, { x, y }: Point) {
  let inside = false;
  let a = points[points.length - 1];
  for (const b of points) {
    if (a.y > y !== b.y > y && x < a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y)) inside = !inside;
    a = b;
  }
  return inside;
}

/** Expands a track to a constant number of vertices, one slot per vertex that ever existed. */
function slots(life: Contour[]): { first: number; steps: Point[][] } {
  const first = life.findIndex(Boolean);
  const alive = life.slice(first);
  // `order` lists slot ids around the outline. `seat` maps this frame's vertices to slots.
  const order: number[] = [];
  const seats: number[][] = [];
  let next = 0;
  alive.forEach((c, k) => {
    const before = seats[k - 1];
    const seat: number[] = [];
    c.points.forEach((_, i) => {
      const from = before ? (c.from?.[i] ?? i) : -1;
      if (from >= 0) seat.push(before[from]);
      else {
        order.splice(i ? order.indexOf(seat[i - 1]) + 1 : 0, 0, next);
        seat.push(next++);
      }
    });
    seats.push(seat);
  });
  const steps = alive.map((c, k) => {
    const at = new Map(seats[k].map((id, i) => [id, c.points[i]]));
    // Start the walk from the last vertex in use, so unused slots always have a neighbour.
    let held = c.points[0];
    for (const id of order) held = at.get(id) ?? held;
    return order.map((id) => (held = at.get(id) ?? held));
  });
  return { first, steps };
}

/** One frame as a plain SVG. */
export function exportSingleFrameSvg(movie: VectorMovie, index: number, smooth = false): string {
  const frame = movie.frames[Math.max(0, Math.min(movie.frames.length - 1, index))];
  const palette = paletteAt(movie, frame.index);
  const byColor = new Map<number, string>();
  for (const c of frame.contours)
    byColor.set(c.colorIndex, (byColor.get(c.colorIndex) ?? '') + outline(c.points, smooth));
  return [
    open(movie, false),
    `<rect width="100%" height="100%" fill="${palette[0]}"/>`,
    ...[...byColor].sort((a, b) => a[0] - b[0]).map(([k, d]) => `<path fill="${palette[k]}" d="${d}"/>`),
    `</svg>`,
  ].join('\n');
}

import type { Point, VectorMovie } from './types';
import { encode9FCompressed } from './codec';
import { alignPolygonRotation, resampleClosedPolygon } from './continuity';

function uint8ToBase64(bytes: Uint8Array): string {
  let bin = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(bin);
}

/**
 * Exports a SINGLE self-contained, 60fps continuously morphing animated `.svg` file!
 * Embeds the gzip-compressed `.9f` binary payload + a tiny (~2 KB) inline decoder/interpolator
 * so anyone can open the `.svg` directly in a browser with zero external dependencies.
 */
export async function exportStandaloneAnimatedSvg(
  movie: VectorMovie,
  options: { smoothCurves?: boolean; interpolate?: boolean } = {},
): Promise<string> {
  const compressed = await encode9FCompressed(movie);
  const b64 = uint8ToBase64(compressed);
  const bg = movie.palette[0] ?? '#120824';
  const smooth = options.smoothCurves ?? true;
  const interp = options.interpolate ?? true;

  // Minified inline 9FV1/9FGZ decoder + 60fps SVG path morph player
  const playerScript = `
(async()=>{
const B="${b64}",SMOOTH=${smooth ? 1 : 0},INTERP=${interp ? 1 : 0};
const root=document.getElementById("nf-layers");
const rawB=Uint8Array.from(atob(B),c=>c.charCodeAt(0));
let bytes=rawB;
if(rawB[0]===57&&rawB[1]===70&&rawB[2]===71&&rawB[3]===90){
  const ds=new DecompressionStream("gzip");
  const w=ds.writable.getWriter();w.write(rawB.subarray(4));w.close();
  const rd=ds.readable.getReader(),ch=[];let t=0;
  for(;;){const {done,value}=await rd.read();if(done)break;ch.push(value);t+=value.length;}
  bytes=new Uint8Array(t);let o=0;for(const c of ch){bytes.set(c,o);o+=c.length;}
}
let p=4;
const u8=()=>bytes[p++],u16=()=>u8()|(u8()<<8);
const uv=()=>{let s=0,r=0;for(;;){const b=u8();r|=(b&127)<<s;if(!(b&128))return r>>>0;s+=7;}};
const sv=()=>{const z=uv();return (z>>>1)^-(z&1);};
const W=u16(),H=u16(),fps=u16()/100;u8();
const palLen=u8(),pal=[];
for(let i=0;i<palLen;i++)pal.push("#"+[u8(),u8(),u8()].map(v=>v.toString(16).padStart(2,"0")).join(""));
const fc=uv(),frames=[];let prev=new Map();
for(let fi=0;fi<fc;fi++){
  u8();const cc=uv(),cs=[],curr=new Map();
  for(let ci=0;ci<cc;ci++){
    const m=u8(),col=(m&15)|((m>>2)&48),dt=(m&32)!==0,tid=uv();let pts;
    if(dt){const pp=prev.get(tid);pts=pp.map(q=>[q[0]+sv(),q[1]+sv()]);}
    else{const n=uv();pts=new Array(n);
      if(n===0&&bytes[3]===50){
        const ref=prev.get(tid),count=uv();pts=count?[]:ref;
        for(let i=0;i<count;i++){const q=ref[Math.floor(i*ref.length/count)];pts.push([q[0]+sv(),q[1]+sv()]);}
      }
      if(n>0){let x=uv(),y=uv();pts[0]=[x,y];for(let i=1;i<n;i++){x+=sv();y+=sv();pts[i]=[x,y];}}}
    cs.push({tid,col,pts});curr.set(tid,pts);
  }
  prev=curr;frames.push(cs);
}
const toD=(pts)=>{
  const n=pts.length;if(n<3)return "";
  if(!SMOOTH){let d="M"+pts[0][0].toFixed(1)+" "+pts[0][1].toFixed(1);for(let i=1;i<n;i++)d+="L"+pts[i][0].toFixed(1)+" "+pts[i][1].toFixed(1);return d+"Z";}
  let d="";
  for(let i=0;i<n;i++){
    const a=pts[i],b=pts[(i+1)%n],mx=(a[0]+b[0])/2,my=(a[1]+b[1])/2;
    if(i===0){const pr=pts[n-1];d="M"+((pr[0]+a[0])/2).toFixed(1)+" "+((pr[1]+a[1])/2).toFixed(1);}
    d+="Q"+a[0].toFixed(1)+" "+a[1].toFixed(1)+" "+mx.toFixed(1)+" "+my.toFixed(1);
  }
  return d+"Z";
};
const NS="http://www.w3.org/2000/svg";
const bandEls=[],fades=[];
for(let c=1;c<pal.length;c++){
  const el=document.createElementNS(NS,"path");
  el.setAttribute("fill",pal[c]);el.setAttribute("fill-rule","evenodd");
  if(pal.length>2){el.setAttribute("stroke",pal[c]);el.setAttribute("stroke-width","0.7");el.setAttribute("stroke-linejoin","round");}
  root.appendChild(el);bandEls[c]=el;
  fades[c]=[0,1].map(()=>{const path=document.createElementNS(NS,"path");
    path.setAttribute("fill",pal[c]);path.setAttribute("fill-rule","evenodd");root.appendChild(path);return path;});
}
const sample=${resampleClosedPolygon.toString()},align=${alignPolygonRotation.toString()};
const points=pts=>pts.map(([x,y])=>({x,y}));
let t0=performance.now();
const tick=(now)=>{
  const ff=((now-t0)/1000)*fps;
  const idx0=((Math.floor(ff)%fc)+fc)%fc,idx1=(idx0+1)%fc;
  const rt=INTERP?(ff-Math.floor(ff)):0,t=rt*rt*(3-2*rt),inv=1-t;
  const f0=frames[idx0],f1=frames[idx1],m1=new Map();
  for(const c of f1)m1.set(c.tid,c);
  const byBand=Array.from({length:pal.length},()=>"");
  const fading=byBand.map(()=>["",""]);
  function fade(c,side,scale){
    const n=c.pts.length;
    let x=0,y=0;for(const p of c.pts){x+=p[0]/n;y+=p[1]/n;}
    fading[c.col][side]+=toD(c.pts.map(([u,v])=>[x+(u-x)*scale,y+(v-y)*scale]));
  }
  for(const c0 of f0){
    const c1=m1.get(c0.tid);
    if(c1)m1.delete(c0.tid);
    if(!c1&&t>0.01){if(t<0.98)fade(c0,0,1-t*0.35);continue;}
    if(c1&&t>0){
      if(!c0.pair){
        const n=Math.max(c0.pts.length,c1.pts.length);
        const a=points(c0.pts),b=points(c1.pts);
        if(a.length===b.length)c0.pair=[a,b];
        else{const from=sample(a,n);c0.pair=[from,align(from,sample(b,n))];}
      }
      const [from,to]=c0.pair;
      const mp=from.map((a,i)=>[a.x*inv+to[i].x*t,a.y*inv+to[i].y*t]);
      byBand[c0.col]+=toD(mp);
    }else{
      byBand[c0.col]+=toD(c0.pts);
    }
  }
  if(t>0.02)for(const c of m1.values())fade(c,1,0.65+t*0.35);
  for(let c=1;c<pal.length;c++){
    bandEls[c].setAttribute("d",byBand[c]);
    fades[c].forEach((path,i)=>{path.setAttribute("d",fading[c][i]);path.setAttribute("opacity",i?t:inv);});
  }
  if(fc>1)requestAnimationFrame(tick);
};
requestAnimationFrame(tick);
})();`.trim();

  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${movie.width} ${movie.height}" width="${movie.width * 2}" height="${movie.height * 2}">`,
    `  <!-- Generated by 9Fingers Studio 2026 | ${movie.frames.length} frames @ ${movie.fps}fps | ${compressed.length} bytes compressed .9f payload -->`,
    `  <rect width="100%" height="100%" fill="${bg}"/>`,
    `  <g id="nf-layers"></g>`,
    `  <script><![CDATA[${playerScript}]]></script>`,
    `</svg>`,
  ].join('\n');
}

/**
 * Exports a pure declarative SMIL Animated SVG (ZERO JavaScript!) that plays
 * even inside `<img>` tags or sanitized viewers.
 * Normalizes the primary silhouette/band slots to uniform vertex counts so SMIL
 * interpolates smoothly between frames.
 */
export function exportPureSmilSvg(movie: VectorMovie, maxVertsPerSlot = 48): string {
  const bg = movie.palette[0] ?? '#120824';
  const count = movie.frames.length;
  const dur = Math.max(0.1, count / Math.max(1, movie.fps));

  if (count === 0) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${movie.width} ${movie.height}"><rect width="100%" height="100%" fill="${bg}"/></svg>`;
  }

  // Group all persistent tracks across the clip
  const trackOrder: Array<{ trackId: number; colorIndex: number; vertexCount: number }> = [];
  const trackMap = new Map<number, { colorIndex: number; frames: Map<number, Point[]> }>();

  for (let fi = 0; fi < count; fi++) {
    for (const c of movie.frames[fi].contours) {
      let entry = trackMap.get(c.trackId);
      if (!entry) {
        entry = { colorIndex: c.colorIndex, frames: new Map() };
        trackMap.set(c.trackId, entry);
      }
      entry.frames.set(fi, c.points);
    }
  }

  // Keep top tracks sorted by colorIndex, then persistence
  for (const [trackId, data] of trackMap.entries()) {
    const firstPts = data.frames.values().next().value as Point[] | undefined;
    const vCount = Math.min(maxVertsPerSlot, Math.max(8, firstPts?.length ?? maxVertsPerSlot));
    trackOrder.push({ trackId, colorIndex: data.colorIndex, vertexCount: vCount });
  }
  trackOrder.sort((a, b) => a.colorIndex - b.colorIndex || a.trackId - b.trackId);

  const pathsXml: string[] = [];

  for (const slot of trackOrder) {
    const entry = trackMap.get(slot.trackId)!;
    const fill = movie.palette[slot.colorIndex] ?? '#ffffff';
    const values: string[] = [];
    let lastPts: Point[] | null = null;

    // Find a sensible collapsed anchor for frames where this track doesn't exist
    const firstValid = entry.frames.values().next().value as Point[];
    const anchor = firstValid[0] ?? { x: movie.width / 2, y: movie.height / 2 };

    for (let fi = 0; fi < count; fi++) {
      const raw = entry.frames.get(fi);
      let pts: Point[];
      if (raw) {
        pts = raw.length === slot.vertexCount ? raw : resampleClosedPolygon(raw, slot.vertexCount);
        if (lastPts) pts = alignPolygonRotation(lastPts, pts);
        lastPts = pts;
      } else {
        // Degenerate zero-area polygon at last known point (keeps SMIL vertex count identical!)
        const p = lastPts?.[0] ?? anchor;
        pts = Array.from({ length: slot.vertexCount }, () => p);
      }
      values.push(pointsToSvgPath(pts));
    }
    // Loop seamlessly back to frame 0
    if (count > 1) values.push(values[0]);

    if (count === 1) {
      pathsXml.push(`  <path fill="${fill}" fill-rule="evenodd" d="${values[0]}"/>`);
    } else {
      pathsXml.push(
        `  <path fill="${fill}" fill-rule="evenodd" d="${values[0]}">` +
          `<animate attributeName="d" dur="${dur.toFixed(2)}s" repeatCount="indefinite" values="${values.join(';')}"/>` +
          `</path>`,
      );
    }
  }

  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${movie.width} ${movie.height}" width="${movie.width * 2}" height="${movie.height * 2}">`,
    `  <!-- Pure SMIL Zero-JS Vector Animation | Generated by 9Fingers Studio 2026 -->`,
    `  <rect width="100%" height="100%" fill="${bg}"/>`,
    ...pathsXml,
    `</svg>`,
  ].join('\n');
}

function pointsToSvgPath(pts: Point[]): string {
  if (pts.length === 0) return '';
  let d = `M${Math.round(pts[0].x)} ${Math.round(pts[0].y)}`;
  for (let i = 1; i < pts.length; i++) {
    d += `L${Math.round(pts[i].x)} ${Math.round(pts[i].y)}`;
  }
  return d + 'Z';
}

/**
 * Exports a single static frame as a clean SVG file.
 */
export function exportSingleFrameSvg(movie: VectorMovie, frameIndex: number): string {
  const frame = movie.frames[Math.max(0, Math.min(movie.frames.length - 1, frameIndex))];
  const bg = movie.palette[0] ?? '#120824';
  const byBand = new Map<number, string>();

  if (frame) {
    for (const c of frame.contours) {
      const prev = byBand.get(c.colorIndex) ?? '';
      byBand.set(c.colorIndex, prev + pointsToSvgPath(c.points));
    }
  }

  const paths: string[] = [];
  const multi = movie.palette.length > 2;
  for (let b = 1; b < movie.palette.length; b++) {
    const d = byBand.get(b);
    if (d) {
      const col = movie.palette[b];
      const seamAttr = multi ? ` stroke="${col}" stroke-width="0.7" stroke-linejoin="round"` : '';
      paths.push(`  <path fill="${col}"${seamAttr} fill-rule="evenodd" d="${d}"/>`);
    }
  }

  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${movie.width} ${movie.height}">`,
    `  <rect width="100%" height="100%" fill="${bg}"/>`,
    ...paths,
    `</svg>`,
  ].join('\n');
}

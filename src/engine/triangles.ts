/// <reference types="@webgpu/types" />
import { buildContour } from './vectorizer';
import { hexToRgb } from './color';
import type { Contour, Point } from './types';

// Each proposal bisects a rectangle along one diagonal. Reduce each half to
// sum(R,G,B) and count. SSE differences are exact without the common sum(x²).
const shader = `
@group(0) @binding(0) var<storage,read> pixels: array<u32>;
@group(0) @binding(1) var<storage,read> tiles: array<vec4u>;
@group(0) @binding(2) var<storage,read_write> sums: array<vec4u>;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id:vec3u) {
  let k=id.x;
  if(k>=arrayLength(&tiles)){return;}
  let box=tiles[k];
  var s:array<vec4u,4>;
  for(var y=0u;y<box.w;y++){
    for(var x=0u;x<box.z;x++){
      let p=pixels[(box.y+y)*WIDTH+box.x+x];
      let rgb=vec4u(p&255u,(p>>8u)&255u,(p>>16u)&255u,1u);
      let a=select(0u,1u,(2u*x+1u)*box.w<(2u*y+1u)*box.z);
      let b=select(2u,3u,(2u*x+1u)*box.w+(2u*y+1u)*box.z>=2u*box.z*box.w);
      s[a]+=rgb;s[b]+=rgb;
    }
  }
  for(var i=0u;i<4u;i++){sums[k*4u+i]=s[i];}
}`;

let device: GPUDevice | undefined;
const pipelines = new Map<number, GPUComputePipeline>();
async function gpuSums(data: Uint8ClampedArray, width: number, tiles: Uint32Array) {
  if (!device) {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) throw Error('No GPU adapter');
    device = await adapter.requestDevice();
    void device.lost.then(() => {
      device = undefined;
      pipelines.clear();
    });
  }
  const d = device;
  if (!pipelines.has(width))
    pipelines.set(
      width,
      await d.createComputePipelineAsync({
        layout: 'auto',
        compute: {
          module: d.createShaderModule({ code: shader.replace('WIDTH', width + 'u') }),
          entryPoint: 'main',
        },
      }),
    );
  const pipeline = pipelines.get(width)!;
  const size = tiles.byteLength * 4;
  const buffers: GPUBuffer[] = [];
  function buffer(size: number, usage: number) {
    const b = d.createBuffer({ size, usage });
    buffers.push(b);
    return b;
  }
  try {
    const input = buffer(data.byteLength, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
    const rects = buffer(tiles.byteLength, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
    const output = buffer(size, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
    const read = buffer(size, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
    d.queue.writeBuffer(input, 0, new Uint8Array(data));
    d.queue.writeBuffer(rects, 0, new Uint32Array(tiles));
    const encoder = d.createCommandEncoder(),
      pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(
      0,
      d.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [input, rects, output].map((buffer, binding) => ({ binding, resource: { buffer } })),
      }),
    );
    pass.dispatchWorkgroups(Math.ceil(tiles.length / 256));
    pass.end();
    encoder.copyBufferToBuffer(output, 0, read, 0, size);
    d.queue.submit([encoder.finish()]);
    await read.mapAsync(GPUMapMode.READ);
    return new Uint32Array(read.getMappedRange().slice(0));
  } finally {
    for (const b of buffers) b.destroy();
  }
}

function cpuSums(data: Uint8ClampedArray, width: number, tiles: Uint32Array) {
  const sums = new Uint32Array(tiles.length * 4);
  for (let i = 0; i < tiles.length; i += 4) {
    const left = tiles[i],
      top = tiles[i + 1],
      w = tiles[i + 2],
      h = tiles[i + 3];
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const p = 4 * ((top + y) * width + left + x);
        const a = (2 * x + 1) * h,
          b = (2 * y + 1) * w;
        for (const side of [a < b ? 1 : 0, a + b >= 2 * w * h ? 3 : 2]) {
          const j = 4 * (i + side);
          sums[j] += data[p];
          sums[j + 1] += data[p + 1];
          sums[j + 2] += data[p + 2];
          sums[j + 3]++;
        }
      }
  }
  return sums;
}

export async function fitTriangles(image: ImageData, palette: string[], passes: number, penalty: number) {
  const { width, height, data } = image,
    colors = palette.map(hexToRgb);
  const tiles: number[] = [],
    children: number[][][] = [];
  function add(x: number, y: number, w: number, h: number, depth: number) {
    const k = tiles.length / 4;
    tiles.push(x, y, w, h);
    children[k] = [];
    if (depth && w >= 4 && h >= 4) {
      // Deterministic mutations of the split point give repeatable results
      // across frames. Compete against both the parent and the regular grid.
      const variants = depth > 0 && depth <= 2 && w >= 6 && h >= 6 && w <= 12 && h <= 12 ? passes : 0;
      let seed = ((x * 73856093) ^ (y * 19349663) ^ (w * 83492791)) >>> 0;
      const mutate = (span: number) => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return 2 + (seed % (span - 3));
      };
      for (let m = 0; m <= variants; m++) {
        const a = m ? mutate(w) : w >> 1,
          b = m ? mutate(h) : h >> 1;
        children[k].push([
          add(x, y, a, b, m ? 0 : depth - 1),
          add(x + a, y, w - a, b, m ? 0 : depth - 1),
          add(x, y + b, a, h - b, m ? 0 : depth - 1),
          add(x + a, y + b, w - a, h - b, m ? 0 : depth - 1),
        ]);
      }
    }
    return k;
  }
  const roots: number[] = [];
  for (let y = 0; y < height; y += 32)
    for (let x = 0; x < width; x += 32)
      roots.push(add(x, y, Math.min(32, width - x), Math.min(32, height - y), Math.min(4, passes + 1)));
  const boxes = Uint32Array.from(tiles);
  let sums: Uint32Array | undefined;
  if (globalThis.navigator?.gpu) {
    try {
      sums = await gpuSums(data, width, boxes);
    } catch (error) {
      console.warn('Using CPU triangle fitting', error);
    }
  }
  const stats = sums ?? cpuSums(data, width, boxes);
  function fit(j: number) {
    let loss = Infinity,
      index = 0;
    for (let c = 0; c < colors.length; c++) {
      const [r, g, b] = colors[c];
      const v =
        stats[j + 3] * (r * r + g * g + b * b) - 2 * (r * stats[j] + g * stats[j + 1] + b * stats[j + 2]);
      if (v < loss) {
        loss = v;
        index = c;
      }
    }
    return { loss, index };
  }
  function solve(k: number): { loss: number; contours: Contour[] } {
    const x = tiles[4 * k],
      y = tiles[4 * k + 1],
      w = tiles[4 * k + 2],
      h = tiles[4 * k + 3];
    const a = { x, y },
      b = { x: x + w, y },
      c = { x: x + w, y: y + h },
      d = { x, y: y + h };
    const shapes: Point[][] = [
      [a, b, c],
      [a, c, d],
      [a, b, d],
      [b, c, d],
    ];
    let best = { loss: Infinity, contours: [] as Contour[] };
    for (const offset of [0, 2]) {
      const l = fit(16 * k + offset * 4),
        r = fit(16 * k + offset * 4 + 4);
      const contours: Contour[] = [];
      if (l.index === r.index) {
        if (l.index) contours.push(buildContour([a, b, c, d], l.index));
      } else {
        if (l.index) contours.push(buildContour(shapes[offset], l.index));
        if (r.index) contours.push(buildContour(shapes[offset + 1], r.index));
      }
      const loss = l.loss + r.loss + penalty * contours.length;
      if (loss < best.loss) best = { loss, contours };
    }
    for (const variant of children[k]) {
      const parts = variant.map(solve);
      const loss = parts.reduce((v, p) => v + p.loss, 0);
      if (loss < best.loss) best = { loss, contours: parts.flatMap((p) => p.contours) };
    }
    return best;
  }
  return roots.flatMap((k) => solve(k).contours);
}

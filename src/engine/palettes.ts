import type { PalettePreset, PipelineSettings } from './types';

export const PALETTE_PRESETS: PalettePreset[] = [
  {
    id: 'source-auto',
    name: 'Source Video Colors (True Rotoscope)',
    description: 'Learns a locked flat-color palette directly from your video via K-Means++',
    colors: ['#10121a', '#4a5568', '#8a99ad', '#d6c2a8', '#f5efe6'],
    backdrop: 'solid',
    useSourceColors: true,
  },
  {
    id: '9fingers-classic',
    name: '9 Fingers (Spaceballs)',
    description: 'Iconic Amiga demo silhouette: deep void, electric magenta, cyan, acid yellow',
    colors: ['#120824', '#6b1d73', '#ff2d95', '#f7e633', '#fff9c4'],
    backdrop: 'spaceballs-bars',
  },
  {
    id: 'state-of-the-art',
    name: 'State of the Art (1992)',
    description: 'High-energy synthwave duotone dancer over Amiga copper bars',
    colors: ['#070b1a', '#1b2c68', '#ff2a85', '#00f0ff', '#ffffff'],
    backdrop: 'amiga-copper',
  },
  {
    id: 'another-world',
    name: 'Another World (Chahi)',
    description: 'Moody 1991 cinematic steel-blue shadows with crisp amber rim highlights',
    colors: ['#0c1220', '#243b5e', '#4c6f96', '#c78a4b', '#f4d9a6'],
    backdrop: 'solid',
  },
  {
    id: 'noir-ink',
    name: 'Noir Silhouette',
    description: 'Stark high-contrast ink rotoscope with crimson accent',
    colors: ['#0d0d10', '#3a3a44', '#7a7a86', '#d6d2c8', '#f4efe6'],
    backdrop: 'solid',
  },
  {
    id: 'phosphor-crt',
    name: 'Amiga Phosphor (Monotonic)',
    description: 'CRT terminal emerald vector oscilloscope glow (dark -> bright)',
    colors: ['#03120b', '#084c2a', '#0f9e56', '#3ef296', '#c8ffe2'],
    backdrop: 'solid',
  },
  {
    id: 'sunset-rotoscope',
    name: 'VHS Sunset',
    description: 'Warm rotoscope plum, crimson, coral, and gold layers',
    colors: ['#1a0814', '#69183c', '#e83a59', '#ff8c42', '#ffd166', '#fff5d6'],
    backdrop: 'amiga-copper',
  },
];

export function getPalettePreset(id: string): PalettePreset {
  return PALETTE_PRESETS.find((p) => p.id === id) ?? PALETTE_PRESETS[0];
}

/**
 * Samples `count` evenly spaced colors along a preset's gradient ramp so stylized
 * palettes work smoothly with ANY number of K-Means color bands (2..64).
 */
export function expandPaletteColors(ramp: string[], count: number): string[] {
  if (count <= 0) return [];
  if (count === ramp.length) return ramp.slice();
  if (count === 1) return [ramp[0]];

  const parse = (hex: string): [number, number, number] => {
    const n = parseInt(hex.replace('#', ''), 16) || 0;
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const toHex = (r: number, g: number, b: number) =>
    '#' +
    [r, g, b]
      .map((v) =>
        Math.max(0, Math.min(255, Math.round(v)))
          .toString(16)
          .padStart(2, '0'),
      )
      .join('');

  const parsed = ramp.map(parse);
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const pos = (i / (count - 1)) * (parsed.length - 1);
    const i0 = Math.floor(pos);
    const i1 = Math.min(parsed.length - 1, i0 + 1);
    const t = pos - i0;
    out.push(
      toHex(
        parsed[i0][0] + (parsed[i1][0] - parsed[i0][0]) * t,
        parsed[i0][1] + (parsed[i1][1] - parsed[i0][1]) * t,
        parsed[i0][2] + (parsed[i1][2] - parsed[i0][2]) * t,
      ),
    );
  }
  return out;
}

export interface StudioPreset {
  id: string;
  name: string;
  tagline: string;
  patch: Partial<PipelineSettings>;
}

function style(
  name: string,
  tagline: string,
  maxDimension: number,
  fps: number,
  bands: number,
  refinement: number,
  engine: PipelineSettings['engine'] = 'trace',
): StudioPreset {
  return {
    id: name.toLowerCase(),
    name,
    tagline,
    patch: {
      ...(name === 'Ultra' ? { duration: 1 } : {}),
      engine,
      maxDimension,
      fps,
      bands,
      refinement,
      segmentation: engine === 'layered' ? 'ai-webgpu' : 'color-cel',
      paletteId: 'source-auto',
      preBlur: 2,
      minArea: 14,
      simplifyEpsilon: 1.2,
      smoothPasses: engine === 'illustration' ? 1 : 0,
      temporalSmooth: 0.2,
      morphLock: false,
      threshold: -1,
      invert: false,
    },
  };
}

export const STUDIO_PRESETS: StudioPreset[] = [
  style('Faithful', '16 colours · preserve fine edges', 640, 20, 16, 2),
  style('Ultra', '32 colours · 1 second or still', 1280, 30, 32, 3),
  style('Floppy', '4 colours · 8 fps · 880 KiB target', 256, 8, 4, 0),
  style('Primitive', 'Adaptive triangles · WebGPU or CPU', 320, 12, 16, 2, 'triangles'),
  style('Layered', 'AI subject · simplified scenery', 420, 12, 16, 1, 'layered'),
  style('Illustration', 'Rounded contours · smooth curves', 512, 15, 16, 1, 'illustration'),
  {
    id: 'another-world-color',
    name: 'Classic',
    tagline: 'True video colors · flat bilateral polygons (best for any real footage)',
    patch: {
      segmentation: 'color-cel',
      fps: 12,
      maxDimension: 320,
      bands: 8,
      preBlur: 2,
      simplifyEpsilon: 1.0,
      smoothPasses: 0,
      minArea: 10,
      temporalSmooth: 0.25,
      morphLock: false,
      paletteId: 'source-auto',
    },
  },
  {
    id: '9fingers-ai',
    name: '9 Fingers AI Cutout',
    tagline: 'WebGPU subject cutout (RMBG-1.4) over Spaceballs backdrop',
    patch: {
      segmentation: 'ai-webgpu',
      aiModel: 'briaai/RMBG-1.4',
      fps: 12,
      maxDimension: 320,
      bands: 1,
      preBlur: 1,
      simplifyEpsilon: 1.2,
      smoothPasses: 1,
      minArea: 14,
      temporalSmooth: 0.25,
      morphLock: false,
      paletteId: '9fingers-classic',
    },
  },
  {
    id: '9fingers-ai-cel',
    name: 'Another World AI Subject',
    tagline: 'AI-isolated subject with 5 flat color bands over clean backdrop',
    patch: {
      segmentation: 'ai-webgpu',
      aiModel: 'briaai/RMBG-1.4',
      fps: 12,
      maxDimension: 320,
      bands: 5,
      preBlur: 2,
      simplifyEpsilon: 1.0,
      smoothPasses: 0,
      minArea: 10,
      temporalSmooth: 0.25,
      morphLock: false,
      paletteId: 'source-auto',
    },
  },
  {
    id: '9fingers-luma',
    name: '9 Fingers High-Contrast',
    tagline: 'Instant zero-download monochrome silhouette (best on backlit footage)',
    patch: {
      segmentation: 'luma-silhouette',
      fps: 12,
      maxDimension: 320,
      threshold: -1,
      invert: false,
      bands: 1,
      preBlur: 1,
      simplifyEpsilon: 1.3,
      smoothPasses: 1,
      minArea: 16,
      temporalSmooth: 0.25,
      morphLock: true,
      morphVertices: 64,
      paletteId: '9fingers-classic',
    },
  },
];

export const DEFAULT_SETTINGS: PipelineSettings = {
  engine: 'trace',
  refinement: 1,
  targetKB: 0,
  fps: 12,
  maxDimension: 320,
  width: 320,
  height: 200,
  startTime: 0,
  duration: 4,
  segmentation: 'color-cel',
  aiModel: 'briaai/RMBG-1.4',
  threshold: -1,
  invert: false,
  bands: 12,
  temporalSmooth: 0.25,
  preBlur: 2,
  simplifyEpsilon: 1.0,
  smoothPasses: 0,
  minArea: 10,
  morphLock: false,
  morphVertices: 64,
  keyframeInterval: 18,
  paletteId: 'source-auto',
};

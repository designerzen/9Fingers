import type { PalettePreset, PipelineSettings } from './types';

export const PALETTE_PRESETS: PalettePreset[] = [
  {
    id: '9fingers-classic',
    name: '9 Fingers (Spaceballs)',
    description: 'Iconic Amiga demo silhouette: electric magenta-purple, acid yellow highlight, deep void',
    colors: ['#120824', '#f7e633', '#ff2d95', '#5cf2ff', '#ffffff'],
    backdrop: 'spaceballs-bars',
  },
  {
    id: 'state-of-the-art',
    name: 'State of the Art (1992)',
    description: 'High-energy synthwave duotone dancer over Amiga copper bars',
    colors: ['#070b1a', '#00f0ff', '#ff2a85', '#ffe866', '#ffffff'],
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
    description: 'Razor-sharp stark black & ivory rotoscope for maximum compression',
    colors: ['#f4efe6', '#0d0d10', '#4a4a55', '#8c8c96', '#d4452b'],
    backdrop: 'solid',
  },
  {
    id: 'phosphor-crt',
    name: 'Amiga Phosphor',
    description: 'CRT terminal emerald vector oscilloscope glow',
    colors: ['#03120b', '#14e87b', '#0a8a4b', '#8effc1', '#ffffff'],
    backdrop: 'solid',
  },
  {
    id: 'sunset-rotoscope',
    name: 'VHS Sunset',
    description: 'Warm rotoscope crimson, coral, and gold layers',
    colors: ['#1a0814', '#e83a59', '#ff8c42', '#ffd166', '#fff5d6'],
    backdrop: 'amiga-copper',
  },
];

export function getPalettePreset(id: string): PalettePreset {
  return PALETTE_PRESETS.find((p) => p.id === id) ?? PALETTE_PRESETS[0];
}

export interface StudioPreset {
  id: string;
  name: string;
  tagline: string;
  patch: Partial<PipelineSettings>;
}

export const STUDIO_PRESETS: StudioPreset[] = [
  {
    id: '9fingers-ai',
    name: '9 Fingers AI Silhouette',
    tagline: 'WebGPU subject cutout → bold Spaceballs vector dancer',
    patch: {
      segmentation: 'ai-webgpu',
      fps: 12,
      width: 320,
      height: 200,
      bands: 1,
      simplifyEpsilon: 2.0,
      smoothPasses: 1,
      minArea: 40,
      temporalSmooth: 0.35,
      morphLock: true,
      morphVertices: 48,
      paletteId: '9fingers-classic',
    },
  },
  {
    id: '9fingers-fast',
    name: '9 Fingers Instant Luma',
    tagline: 'Zero-download high-contrast silhouette (fastest)',
    patch: {
      segmentation: 'luma-silhouette',
      fps: 12,
      width: 320,
      height: 200,
      threshold: -1,
      invert: false,
      bands: 1,
      simplifyEpsilon: 2.0,
      smoothPasses: 1,
      minArea: 36,
      temporalSmooth: 0.3,
      morphLock: true,
      morphVertices: 48,
      paletteId: '9fingers-classic',
    },
  },
  {
    id: 'another-world-cel',
    name: 'Another World 4-Band Cel',
    tagline: 'Layered flat-shaded polygons with moody cinematic tones',
    patch: {
      segmentation: 'cel-bands',
      fps: 10,
      width: 320,
      height: 200,
      bands: 4,
      preBlur: 2,
      simplifyEpsilon: 2.2,
      smoothPasses: 0,
      minArea: 48,
      temporalSmooth: 0.4,
      morphLock: true,
      morphVertices: 40,
      paletteId: 'another-world',
    },
  },
  {
    id: 'ultra-compressed',
    name: 'Amiga Floppy Ultra-Tiny',
    tagline: 'Extreme compression (< 2 KB/sec) with 60fps interpolated morphing',
    patch: {
      segmentation: 'luma-silhouette',
      fps: 8,
      width: 256,
      height: 160,
      threshold: -1,
      bands: 1,
      simplifyEpsilon: 3.2,
      smoothPasses: 0,
      minArea: 60,
      temporalSmooth: 0.45,
      morphLock: true,
      morphVertices: 32,
      paletteId: 'state-of-the-art',
    },
  },
];

export const DEFAULT_SETTINGS: PipelineSettings = {
  fps: 12,
  width: 320,
  height: 200,
  startTime: 0,
  duration: 4,
  segmentation: 'luma-silhouette',
  aiModel: 'Xenova/modnet',
  threshold: -1, // Auto Otsu
  invert: false,
  bands: 1,
  temporalSmooth: 0.3,
  preBlur: 1,
  simplifyEpsilon: 2.0,
  smoothPasses: 1,
  minArea: 36,
  morphLock: true,
  morphVertices: 48,
  keyframeInterval: 18,
  paletteId: '9fingers-classic',
};

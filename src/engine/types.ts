export interface Point {
  x: number;
  y: number;
}

/** A closed polygon contour on a given color/tone layer. */
export interface Contour {
  /** Persistent ID linking matched shapes across frames for morphing & delta compression. */
  trackId: number;
  /** Palette index (1..palette.length-1; 0 is background). */
  colorIndex: number;
  /** Whether this contour is an interior hole (rendered via evenodd fill-rule). */
  isHole: boolean;
  /** Signed area (positive = CCW, negative = CW). */
  area: number;
  /** Bounding box in grid coordinates. */
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
  /** Centroid in grid coordinates. */
  centroid: Point;
  /** Ordered polygon vertices in [0..width] x [0..height]. */
  points: Point[];
}

export interface VectorFrame {
  index: number;
  time: number;
  /** Whether this frame is encoded as an I-frame (full state) or P-frame (delta from prev). */
  isKeyframe: boolean;
  contours: Contour[];
}

export interface VectorMovie {
  version: number;
  width: number;
  height: number;
  fps: number;
  /** Palette hex strings; index 0 is background. */
  palette: string[];
  /** Quantization grid multiplier (1 = integer grid, 2 = half-pixel, etc.). */
  quantScale: number;
  frames: VectorFrame[];
}

export type SegmentationMode =
  | 'color-cel'       // True-color RGB bilateral + K-Means++ flat polygon rotoscope (Another World)
  | 'ai-webgpu'       // @huggingface/transformers WebGPU subject cutout (9 Fingers isolated subject)
  | 'luma-silhouette' // Classic high-contrast 9 Fingers monochrome silhouette
  | 'cel-bands'       // Multi-tone luminance posterized cel layers
  | 'diff-key';       // Background difference key against frame 0 / border color

export type BackdropMode =
  | 'solid'
  | 'spaceballs-bars'
  | 'amiga-copper'
  | 'checker-transparent'
  | 'transparent-alpha';

export interface PalettePreset {
  id: string;
  name: string;
  description: string;
  /** Index 0 is background, 1..N are foreground colors (strictly dark -> bright for stylized palettes). */
  colors: string[];
  backdrop: BackdropMode;
  /** When true, palette colors are learned directly from the source video via K-Means++. */
  useSourceColors?: boolean;
}

export interface PipelineSettings {
  refinement?: number;
  targetKB?: number;
  engine?: 'trace' | 'triangles' | 'layered' | 'illustration';
  fps: number;
  /** Long-side target resolution in pixels; short side auto-matches source aspect ratio (zero black bars!). */
  maxDimension: number;
  /** Computed working width (matches source aspect ratio). */
  width: number;
  /** Computed working height (matches source aspect ratio). */
  height: number;
  startTime: number;
  duration: number;
  segmentation: SegmentationMode;
  aiModel: 'briaai/RMBG-1.4' | 'Xenova/modnet';
  /** Threshold for binary silhouette modes (0..255, or -1 for auto Otsu). */
  threshold: number;
  /** Invert foreground/background. */
  invert: boolean;
  /** Number of color regions / tone bands (1..64). */
  bands: number;
  /** Motion-aware temporal smoothing strength (0..0.85). */
  temporalSmooth: number;
  /** Edge-preserving bilateral pre-filter strength (0..3). */
  preBlur: number;
  /** Polygon simplification epsilon in working pixels (0.4..6). */
  simplifyEpsilon: number;
  /** Chaikin corner-smoothing passes (0..2). */
  smoothPasses: number;
  /** Minimum contour area in working pixels² to keep. */
  minArea: number;
  /** Lock matched contours to fixed vertex counts for P-frame delta compression. */
  morphLock: boolean;
  /** Max vertices per contour when morphLock is enabled (16..96). */
  morphVertices: number;
  /** Force an I-frame every N frames for seeking & error resilience. */
  keyframeInterval: number;
  /** Palette preset ID ('source-auto' uses real video colors!). */
  paletteId: string;
}

export interface CompressionStats {
  frameCount: number;
  totalContours: number;
  totalVertices: number;
  avgVerticesPerFrame: number;
  rawSvgBytes: number;
  binaryUncompressedBytes: number;
  binaryCompressedBytes: number;
  bytesPerSecond: number;
  ratioVsRawSvg: number;
  /** How many seconds of video at this bitrate fit on one 880 KB Amiga DD floppy! */
  amigaFloppySeconds: number;
}

export interface ExtractedFrame {
  index: number;
  time: number;
  imageData: ImageData;
}

export interface ProgressCallback {
  (stage: string, progress: number, detail?: string): void;
}

export interface Point {
  x: number;
  y: number;
}

/** A closed polygon contour on a given color/tone band. */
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
  | 'ai-webgpu'       // @huggingface/transformers WebGPU subject matting (RMBG-1.4 / MODNet)
  | 'luma-silhouette' // Fast classic 9 Fingers high-contrast threshold
  | 'cel-bands'       // Multi-tone posterized cel layers (State of the Art / Another World)
  | 'diff-key';       // Background difference key against frame 0 or border color

export type BackdropMode =
  | 'solid'
  | 'spaceballs-bars'
  | 'amiga-copper'
  | 'checker-transparent';

export interface PalettePreset {
  id: string;
  name: string;
  description: string;
  /** Index 0 is background, 1..N are foreground bands (dark -> bright or silhouette -> highlights). */
  colors: string[];
  backdrop: BackdropMode;
}

export interface PipelineSettings {
  fps: number;
  width: number;
  height: number;
  startTime: number;
  duration: number;
  segmentation: SegmentationMode;
  aiModel: 'briaai/RMBG-1.4' | 'Xenova/modnet';
  /** Threshold for binary silhouette modes (0..255, or -1 for auto Otsu). */
  threshold: number;
  /** Invert foreground/background. */
  invert: boolean;
  /** Number of foreground tone bands in cel-bands mode (1..5). */
  bands: number;
  /** Temporal mask smoothing strength (0..0.85). */
  temporalSmooth: number;
  /** Edge-preserving pre-blur radius (0..3). */
  preBlur: number;
  /** Polygon simplification epsilon in working pixels (0.5..8). */
  simplifyEpsilon: number;
  /** Chaikin corner-smoothing passes (0..2). */
  smoothPasses: number;
  /** Minimum contour area in working pixels² to keep. */
  minArea: number;
  /** Lock matched contours to fixed vertex counts for ultra-smooth morphing & P-frame deltas. */
  morphLock: boolean;
  /** Target vertices per contour when morphLock is enabled (16..96). */
  morphVertices: number;
  /** Force an I-frame every N frames for seeking & error resilience. */
  keyframeInterval: number;
  /** Palette preset ID. */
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

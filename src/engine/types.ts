export interface Point {
  x: number;
  y: number;
}

/** A closed polygon contour on a given color/tone layer. */
export interface Contour {
  /** Persistent ID linking matched shapes across frames for morphing & delta compression. */
  trackId: number;
  /**
   * For each vertex, the index of the vertex it continues in the previous frame's
   * contour, ascending, or -1 if it is new. Absent on shapes that just appeared.
   */
  from?: number[];
  /** How far a shape with no predecessor travelled to get here since the previous frame. */
  enter?: Point;
  /** How far a shape with no successor travels on before the next frame. */
  exit?: Point;
  /** Palette index (1..palette.length-1; 0 is background). */
  colorIndex: number;
  /** Whether this contour is an interior hole (wound the other way, so a nonzero fill leaves it open). */
  isHole: boolean;
  /** Signed area (positive = CCW, negative = CW). */
  area: number;
  /** Bounding box in grid coordinates. */
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
  /** Centroid in grid coordinates. */
  centroid: Point;
  /** Ordered polygon vertices. Shapes that touch the frame run slightly past its edge. */
  points: Point[];
}

export interface VectorFrame {
  index: number;
  time: number;
  /** Starts a new scene. Nothing carries over or morphs across it. */
  isKeyframe: boolean;
  /** This scene's palette. Falls back to the movie palette. */
  palette?: string[];
  contours: Contour[];
}

export interface VectorMovie {
  version: number;
  width: number;
  height: number;
  fps: number;
  /** First scene's palette. Index 0 is background. Use `paletteAt` for a given frame. */
  palette: string[];
  /** Coordinate steps per pixel (1 = whole pixels, 2 = half pixels, etc.). */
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
  /** Extra detail passes (0..3). Each one halves the error a shape has to remove to be kept. */
  refinement: number;
  /** Largest compressed size in KiB, or 0 for no limit. */
  targetKB: number;
  engine: 'trace' | 'triangles' | 'layered' | 'illustration';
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
  /** Detail threshold in working pixels². Regions that remove less error than their outline costs are merged. */
  minArea: number;
  /** Coordinate steps per working pixel (1, 2 or 4). Finer steps move more smoothly and take more space. */
  precision: number;
  /** Palette preset ID ('source-auto' uses real video colors!). */
  paletteId: string;
}

export interface CompressionStats {
  frameCount: number;
  sceneCount: number;
  totalContours: number;
  totalVertices: number;
  avgVerticesPerFrame: number;
  /** Share of shapes that continue one from the previous frame, ignoring cuts. */
  carriedShare: number | null;
  rawSvgBytes: number;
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

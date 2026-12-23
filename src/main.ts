/// <reference types="vite/client" />
import './style.css';
import { measure, rasterize } from './engine/quality';
import type {
  BackdropMode,
  CompressionStats,
  ExtractedFrame,
  PipelineSettings,
  SegmentationMode,
  VectorMovie,
} from './engine/types';
import {
  DEFAULT_SETTINGS,
  PALETTE_PRESETS,
  STUDIO_PRESETS,
  getPalettePreset,
} from './engine/palettes';
import {
  computeWorkingDimensions,
  extractImageFrames,
  extractVideoFrames,
  generateSyntheticDancerFrames,
  openVideoSource,
  probeImage,
  type LoadedVideoHandle,
  type MediaSourceInfo,
} from './engine/videoIngest';
import {
  exportVideoWithMediabunny,
  type VideoExportFormat,
} from './engine/videoExport';
import { applyPalette } from './engine/pipeline';
import { vectorize } from './engine/client';
import { paletteAt } from './engine/continuity';
import { decode9F, computeCompressionStats } from './engine/codec';
import {
  exportPureSmilSvg,
  exportSingleFrameSvg,
  exportStandaloneAnimatedSvg,
} from './engine/exporters';
import { renderVectorFrame } from './engine/renderer';
import type { Scene } from './engine/segmentation';
import type { StudioOutput } from './engine/worker';

type ViewMode = 'vector' | 'split' | 'mask' | 'wipe' | 'error';

interface AppState {
  settings: PipelineSettings;
  sourceInfo: MediaSourceInfo;
  loadedVideo: LoadedVideoHandle | null;
  loadedImageUrl: string | null;
  extractedFrames: ExtractedFrame[];
  masks: StudioOutput['masks'];
  scenes: Scene[];
  movie: VectorMovie | null;
  stats: CompressionStats | null;
  compressedBinary: Uint8Array | null;
  lastElapsedMs: number;
  // Playback & Display
  playing: boolean;
  frameFloat: number;
  playbackRate: number;
  viewMode: ViewMode;
  interpolate: boolean;
  smoothCurves: boolean;
  wireframe: boolean;
  showVertices: boolean;
  crtScanlines: boolean;
  motionTrails: boolean;
  backdrop: BackdropMode;
  localInputFiles: string[];
  busy: boolean;
  abortController: AbortController | null;
}

const state: AppState = {
  settings: { ...DEFAULT_SETTINGS },
  sourceInfo: {
    kind: 'synthetic',
    name: 'Demo: 9 Fingers Dancer (Synthetic Loop)',
    duration: 4,
    naturalWidth: 320,
    naturalHeight: 200,
    byteSize: 0,
  },
  loadedVideo: null,
  loadedImageUrl: null,
  extractedFrames: [],
  masks: [],
  scenes: [],
  movie: null,
  stats: null,
  compressedBinary: null,
  lastElapsedMs: 0,
  playing: true,
  frameFloat: 0,
  playbackRate: 1,
  viewMode: 'split',
  interpolate: true,
  smoothCurves: false,
  wireframe: false,
  showVertices: false,
  crtScanlines: false,
  motionTrails: false,
  backdrop: 'solid',
  localInputFiles: [],
  busy: false,
  abortController: null,
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0s';
  if (sec < 60) return `${sec.toFixed(0)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}m ${s}s`;
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ============================================================================
// DOM Scaffold
// ============================================================================
const appRoot = document.getElementById('app')!;
appRoot.innerHTML = `
  <header class="topbar">
    <div class="brand">
      <h1>9Fingers Studio</h1>
      <span class="badge">2026 WebGPU · Mediabunny · .9f Codec</span>
    </div>
    <div class="topbar-actions">
      <button id="btn-load-demo" class="accent" title="Generate the built-in Spaceballs-inspired dancing silhouette loop">▶ Load Demo Dancer</button>
      <span id="local-input-slot"></span>
      <button id="btn-process" class="primary">⚡ Re-Vectorize</button>
    </div>
  </header>

  <main class="workspace">
    <aside class="sidebar">
      <!-- Source Media -->
      <section class="card">
        <div class="card-title">
          <span>1. Source Media</span>
          <span class="hint">MP4 / MOV / WebM / MKV / PNG / .9f</span>
        </div>
        <div id="dropzone" class="dropzone">
          <p>Drop a video (MP4/MOV/WebM/MKV via Mediabunny), image, or <code>.9f</code> here</p>
          <input id="file-input" type="file" accept="video/*,image/*,.mp4,.mov,.webm,.mkv,.ts,.9f" hidden />
          <div id="source-pill" class="source-pill">Demo: 9 Fingers Dancer</div>
        </div>
        <div class="grid-2">
          <div class="field">
            <div class="field-row"><label for="inp-start">Start (s)</label></div>
            <input id="inp-start" type="number" min="0" step="0.5" value="0" />
          </div>
          <div class="field">
            <div class="field-row"><label for="inp-dur">Clip Length (s)</label></div>
            <input id="inp-dur" type="number" min="0.5" max="30" step="0.5" value="4" />
          </div>
        </div>
        <div class="grid-2">
          <div class="field">
            <div class="field-row"><label for="sel-fps">Vector FPS</label></div>
            <select id="sel-fps">
              <option value="8">8 fps (Ultra-tiny)</option>
              <option value="10">10 fps (Classic)</option>
              <option value="12" selected>12 fps (9 Fingers)</option>
              <option value="15">15 fps (Crisp)</option>
              <option value="20">20 fps</option><option value="30">30 fps</option><option value="24">24 fps (Cinema)</option>
            </select>
          </div>
          <div class="field">
            <div class="field-row">
              <label for="sel-res">Detail Grid</label>
              <span id="val-grid-dim" class="val">320×200</span>
            </div>
            <select id="sel-res">
              <option value="240">240px (Ultra-Tiny)</option>
              <option value="256">256px</option><option value="320" selected>320px (Balanced)</option>
              <option value="420">420px (Crisp)</option>
              <option value="512">512px (Fine HD)</option>
            <option value="640">640px</option><option value="1280">1280px</option></select>
          </div>
        </div>
      </section>

      <!-- Presets -->
      <section class="card">
        <div class="card-title"><span>2. Quick Style Presets</span></div>
        <div id="preset-grid" class="preset-grid"></div>
        <div class="grid-2 fit-controls">
          <div class="field"><label for="refine">Refinement</label>
            <select id="refine"><option value="0">Off</option><option value="1">1 pass</option><option value="2">2 passes</option><option value="3">3 passes</option></select>
          </div>
          <div class="field"><label for="budget">Target KiB · 0 off</label>
            <input id="budget" type="number" min="0" step="1" value="0">
          </div>
        </div>
      </section>

      <!-- Segmentation -->
      <section class="card">
        <div class="card-title"><span>3. Rotoscope Segmentation</span></div>
        <div class="field">
          <label for="sel-seg">Method</label>
          <select id="sel-seg">
            <option value="color-cel" selected>Graphic Color Rotoscope (K-Means++ · Best for Real Video)</option>
            <option value="ai-webgpu">AI Subject Cutout (WebGPU · RMBG-1.4 / MODNet)</option>
            <option value="luma-silhouette">Luma Silhouette (High-Contrast Backlit)</option>
            <option value="cel-bands">Luminance Cel Bands (Monochrome Tiers)</option>
            <option value="diff-key">Background Difference Key</option>
          </select>
        </div>
        <div class="field" id="row-ai-model" style="display:none;">
          <label for="sel-ai-model">In-Browser AI Model</label>
          <select id="sel-ai-model">
            <option value="briaai/RMBG-1.4" selected>RMBG-1.4 (General Objects: Animals, People, Cars)</option>
            <option value="Xenova/modnet">MODNet (Fast, Human Portraits Only)</option>
          </select>
        </div>
        <div class="field" id="row-threshold">
          <div class="field-row">
            <label for="rng-thresh">Threshold</label>
            <span id="val-thresh" class="val">Auto (Otsu)</span>
          </div>
          <input id="rng-thresh" type="range" min="-1" max="245" step="1" value="-1" />
        </div>
        <div class="field" id="row-bands">
          <div class="field-row">
            <label for="rng-bands">Colors / Bands</label>
            <span id="val-bands" class="val">24</span>
          </div>
          <input id="rng-bands" type="range" min="1" max="64" step="1" value="24" />
        </div>
        <div class="field">
          <div class="field-row">
            <label for="rng-blur">Edge-Preserving Smooth</label>
            <span id="val-blur" class="val">2</span>
          </div>
          <input id="rng-blur" type="range" min="0" max="3" step="1" value="2" />
        </div>
        <label class="checkbox-row">
          <span>Invert Silhouette</span>
          <input id="chk-invert" type="checkbox" />
        </label>
        <div class="field">
          <div class="field-row">
            <label for="rng-temp">Temporal Stabilizer</label>
            <span id="val-temp" class="val">0.30</span>
          </div>
          <input id="rng-temp" type="range" min="0" max="0.8" step="0.05" value="0.3" />
        </div>
      </section>

      <!-- Vectorizer & Continuity -->
      <section class="card">
        <div class="card-title"><span>4. Polygons &amp; Continuity</span></div>
        <div class="field">
          <div class="field-row">
            <label for="rng-eps">Simplification (ε)</label>
            <span id="val-eps" class="val">1.0 px</span>
          </div>
          <input id="rng-eps" type="range" min="0.4" max="5" step="0.2" value="1.0" />
        </div>
        <div class="field">
          <div class="field-row">
            <label for="rng-area" title="How much error a shape has to remove to be worth drawing">Detail Threshold</label>
            <span id="val-area" class="val">30</span>
          </div>
          <input id="rng-area" type="range" min="4" max="200" step="2" value="30" />
        </div>
        <div class="field">
          <label for="sel-precision">Vertex Precision</label>
          <select id="sel-precision">
            <option value="1">Whole pixels (Smallest)</option>
            <option value="2" selected>Half pixels</option>
            <option value="4">Quarter pixels (Smoothest)</option>
          </select>
        </div>
      </section>

      <!-- Palette (live) -->
      <section class="card">
        <div class="card-title"><span>5. Live Amiga Palette</span></div>
        <select id="sel-palette"></select>
        <div id="palette-swatches" class="palette-swatches"></div>
        <div class="field">
          <label for="sel-backdrop">Backdrop Effect</label>
          <select id="sel-backdrop">
            <option value="spaceballs-bars" selected>Spaceballs 9 Fingers Raster Bars</option>
            <option value="amiga-copper">Amiga Copper Horizon</option>
            <option value="solid">Solid Flat Color</option>
            <option value="checker-transparent">Transparent Checker</option>
          </select>
        </div>
      </section>
    </aside>

    <section class="stage-area">
      <div class="stage-toolbar">
        <div class="btn-group" id="view-mode-group">
          <button data-view="vector">Vector Only</button>
          <button data-view="split" class="active">Source | Vector</button>
          <button data-view="wipe">Compare</button>
          <button data-view="error">Error map</button>
          <button data-view="mask">Mask</button>
        </div>
        <div class="btn-group">
          <button id="tog-interp" class="active" title="Interpolate vertices at 60fps between vector keyframes">60fps Morph</button>
          <button id="tog-curves" title="Quadratic midpoint smoothing on playback">Smooth Curves</button>
          <button id="tog-trails" title="Spaceballs chromatic echo trails">Echo Trails</button>
          <button id="tog-crt" title="Subtle Amiga CRT scanlines">CRT</button>
          <button id="tog-verts" title="Overlay matched vertices and holes">Vertices</button>
          <button id="tog-wire" title="Wireframe outlines only">Wireframe</button>
        </div>
      </div>

      <div class="viewport-wrap">
        <div class="canvas-pair">
          <div class="canvas-box" id="box-source">
            <canvas id="canvas-source" width="640" height="400"></canvas>
            <span class="canvas-label" id="lbl-source">Source Frame</span>
          </div>
          <div class="canvas-box" id="box-vector">
            <canvas id="canvas-vector" width="640" height="400"></canvas>
            <span class="canvas-label" id="lbl-vector">Continuous 60fps Vector Output</span>
          </div>
        </div>
        <div id="progress-overlay" class="progress-overlay hidden">
          <div id="progress-text" class="progress-text">Processing…</div>
          <div class="progress-bar-track"><div id="progress-bar-fill" class="progress-bar-fill"></div></div>
          <div id="progress-detail" class="progress-detail"></div>
          <button id="btn-cancel">Cancel</button>
        </div>
      </div>

      <div id="diagnostics" hidden>
        <input id="wipe" type="range" min="0" max="100" value="50" aria-label="Source and vector dividing line">
        <output id="quality" title="Measured on the current polygon keyframe before display effects. Lower RGB error and static pixel changes are better."></output>
      </div>
      <div class="playback-bar">
        <button id="btn-play" title="Space plays and pauses. Left and right arrows step one frame.">⏸ Pause</button>
        <input id="scrubber" class="scrubber" type="range" min="0" max="100" step="0.05" value="0" />
        <select id="sel-speed" style="width:82px;">
          <option value="0.25">0.25×</option>
          <option value="0.5">0.5×</option>
          <option value="1" selected>1.0×</option>
          <option value="1.5">1.5×</option>
        </select>
        <span id="timecode" class="timecode">0.00s / 0.00s</span>
      </div>

      <div class="stats-grid">
        <div class="stat-card">
          <div class="k">.9f Compressed Stream</div>
          <div id="stat-size" class="v accent">—</div>
          <div id="stat-scenes" class="sub">—</div>
        </div>
        <div class="stat-card">
          <div class="k">Vector Bitrate</div>
          <div id="stat-bps" class="v ok">—</div>
          <div id="stat-ratio" class="sub">vs one SVG per frame: —</div>
        </div>
        <div class="stat-card">
          <div class="k">Amiga 880 KB Floppy</div>
          <div id="stat-floppy" class="v">—</div>
          <div class="sub">of video per disk at this bitrate</div>
        </div>
        <div class="stat-card">
          <div class="k">Geometry</div>
          <div id="stat-verts" class="v">—</div>
          <div id="stat-speed" class="sub">Processed in —</div>
        </div>
      </div>

      <div class="export-bar">
        <div class="export-group">
          <span class="hint">Vector exports:</span>
          <div class="export-buttons">
            <button id="btn-exp-9f" class="accent">⬇ .9f Binary</button>
            <button id="btn-exp-svg" class="primary">⬇ Standalone 60fps .svg</button>
            <button id="btn-exp-smil">⬇ Pure SMIL .svg</button>
            <button id="btn-exp-frame">⬇ Frame .svg</button>
          </div>
        </div>
        <div class="export-group">
          <span class="hint">Mediabunny video export:</span>
          <div class="export-buttons">
            <select id="sel-exp-fmt" style="width:92px;" title="Output video container format">
              <option value="mp4" selected>MP4 (AVC)</option>
              <option value="webm">WebM (VP9)</option>
              <option value="mov">MOV</option>
            </select>
            <select id="sel-exp-fps" style="width:78px;" title="Output video frame rate">
              <option value="30">30 fps</option>
              <option value="60" selected>60 fps</option>
            </select>
            <select id="sel-exp-scale" style="width:86px;" title="Vector upscale factor">
              <option value="2">2× Scale</option>
              <option value="3">3× Scale</option>
              <option value="4" selected>4× HD</option>
            </select>
            <button id="btn-exp-video" class="primary">🎬 Export Video</button>
          </div>
        </div>
      </div>
    </section>
  </main>
`;

// ============================================================================
// Element refs
// ============================================================================
const el = {
  dropzone: document.getElementById('dropzone') as HTMLDivElement,
  fileInput: document.getElementById('file-input') as HTMLInputElement,
  sourcePill: document.getElementById('source-pill') as HTMLDivElement,
  localInputSlot: document.getElementById('local-input-slot') as HTMLSpanElement,
  btnLoadDemo: document.getElementById('btn-load-demo') as HTMLButtonElement,
  btnProcess: document.getElementById('btn-process') as HTMLButtonElement,
  btnCancel: document.getElementById('btn-cancel') as HTMLButtonElement,
  presetGrid: document.getElementById('preset-grid') as HTMLDivElement,
  inpStart: document.getElementById('inp-start') as HTMLInputElement,
  inpDur: document.getElementById('inp-dur') as HTMLInputElement,
  selFps: document.getElementById('sel-fps') as HTMLSelectElement,
  selRes: document.getElementById('sel-res') as HTMLSelectElement,
  valGridDim: document.getElementById('val-grid-dim') as HTMLSpanElement,
  selSeg: document.getElementById('sel-seg') as HTMLSelectElement,
  rowAiModel: document.getElementById('row-ai-model') as HTMLDivElement,
  selAiModel: document.getElementById('sel-ai-model') as HTMLSelectElement,
  rowThreshold: document.getElementById('row-threshold') as HTMLDivElement,
  rngThresh: document.getElementById('rng-thresh') as HTMLInputElement,
  valThresh: document.getElementById('val-thresh') as HTMLSpanElement,
  rowBands: document.getElementById('row-bands') as HTMLDivElement,
  rngBands: document.getElementById('rng-bands') as HTMLInputElement,
  valBands: document.getElementById('val-bands') as HTMLSpanElement,
  rngBlur: document.getElementById('rng-blur') as HTMLInputElement,
  valBlur: document.getElementById('val-blur') as HTMLSpanElement,
  chkInvert: document.getElementById('chk-invert') as HTMLInputElement,
  rngTemp: document.getElementById('rng-temp') as HTMLInputElement,
  valTemp: document.getElementById('val-temp') as HTMLSpanElement,
  rngEps: document.getElementById('rng-eps') as HTMLInputElement,
  valEps: document.getElementById('val-eps') as HTMLSpanElement,
  rngArea: document.getElementById('rng-area') as HTMLInputElement,
  valArea: document.getElementById('val-area') as HTMLSpanElement,
  selPrecision: document.getElementById('sel-precision') as HTMLSelectElement,
  selPalette: document.getElementById('sel-palette') as HTMLSelectElement,
  paletteSwatches: document.getElementById('palette-swatches') as HTMLDivElement,
  selBackdrop: document.getElementById('sel-backdrop') as HTMLSelectElement,
  viewModeGroup: document.getElementById('view-mode-group') as HTMLDivElement,
  togInterp: document.getElementById('tog-interp') as HTMLButtonElement,
  togCurves: document.getElementById('tog-curves') as HTMLButtonElement,
  togTrails: document.getElementById('tog-trails') as HTMLButtonElement,
  togCrt: document.getElementById('tog-crt') as HTMLButtonElement,
  togVerts: document.getElementById('tog-verts') as HTMLButtonElement,
  togWire: document.getElementById('tog-wire') as HTMLButtonElement,
  boxSource: document.getElementById('box-source') as HTMLDivElement,
  canvasSource: document.getElementById('canvas-source') as HTMLCanvasElement,
  lblSource: document.getElementById('lbl-source') as HTMLSpanElement,
  canvasVector: document.getElementById('canvas-vector') as HTMLCanvasElement,
  lblVector: document.getElementById('lbl-vector') as HTMLSpanElement,
  progressOverlay: document.getElementById('progress-overlay') as HTMLDivElement,
  progressText: document.getElementById('progress-text') as HTMLDivElement,
  progressBarFill: document.getElementById('progress-bar-fill') as HTMLDivElement,
  progressDetail: document.getElementById('progress-detail') as HTMLDivElement,
  btnPlay: document.getElementById('btn-play') as HTMLButtonElement,
  scrubber: document.getElementById('scrubber') as HTMLInputElement,
  selSpeed: document.getElementById('sel-speed') as HTMLSelectElement,
  timecode: document.getElementById('timecode') as HTMLSpanElement,
  statSize: document.getElementById('stat-size') as HTMLDivElement,
  statScenes: document.getElementById('stat-scenes') as HTMLDivElement,
  statBps: document.getElementById('stat-bps') as HTMLDivElement,
  statRatio: document.getElementById('stat-ratio') as HTMLDivElement,
  statFloppy: document.getElementById('stat-floppy') as HTMLDivElement,
  statVerts: document.getElementById('stat-verts') as HTMLDivElement,
  statSpeed: document.getElementById('stat-speed') as HTMLDivElement,
  btnExp9f: document.getElementById('btn-exp-9f') as HTMLButtonElement,
  btnExpSvg: document.getElementById('btn-exp-svg') as HTMLButtonElement,
  btnExpSmil: document.getElementById('btn-exp-smil') as HTMLButtonElement,
  btnExpFrame: document.getElementById('btn-exp-frame') as HTMLButtonElement,
  selExpFmt: document.getElementById('sel-exp-fmt') as HTMLSelectElement,
  selExpFps: document.getElementById('sel-exp-fps') as HTMLSelectElement,
  selExpScale: document.getElementById('sel-exp-scale') as HTMLSelectElement,
  btnExpVideo: document.getElementById('btn-exp-video') as HTMLButtonElement,
};

const refinement = document.querySelector<HTMLSelectElement>('#refine')!;
const budget = document.querySelector<HTMLInputElement>('#budget')!;
const wipe = document.querySelector<HTMLInputElement>('#wipe')!;
const diagnostics = document.querySelector<HTMLDivElement>('#diagnostics')!;
const quality = document.querySelector<HTMLOutputElement>('#quality')!;
refinement.onchange=()=>{state.settings.refinement=Number(refinement.value);};
budget.oninput=()=>{state.settings.targetKB=Math.max(0,Number(budget.value)||0);};
function moveDivider(e:PointerEvent) {
  if(state.viewMode!=='wipe'||!(e.buttons&1)) return;
  el.canvasVector.setPointerCapture(e.pointerId);
  const rect=el.canvasVector.getBoundingClientRect();
  wipe.value=String(100*(e.clientX-rect.left)/rect.width);
}
el.canvasVector.addEventListener('pointerdown',moveDivider);
el.canvasVector.addEventListener('pointermove',moveDivider);
const srcCtx = el.canvasSource.getContext('2d')!;
const vecCtx = el.canvasVector.getContext('2d')!;
const offscreenMaskCanvas = document.createElement('canvas');
const offscreenMaskCtx = offscreenMaskCanvas.getContext('2d')!;

// ============================================================================
// Populate Presets & Palettes
// ============================================================================
for (const preset of STUDIO_PRESETS) {
  const btn = document.createElement('button');
  btn.className = 'preset-btn';
  btn.innerHTML = `<span>${preset.name}</span><small>${preset.tagline}</small>`;
  btn.addEventListener('click', () => {
    Object.assign(state.settings, {engine:'trace',refinement:0,targetKB:preset.id==='floppy'?880:0}, preset.patch);
    for(const child of el.presetGrid.children) child.classList.toggle('active',child===btn);
    const pal = getPalettePreset(state.settings.paletteId);
    state.backdrop = pal.backdrop;
    const isSilhouette = state.settings.bands === 1;
    state.motionTrails = isSilhouette;
    state.smoothCurves = isSilhouette || state.settings.engine==='illustration';
    el.togTrails.classList.toggle('active', state.motionTrails);
    el.togCurves.classList.toggle('active', state.smoothCurves);
    syncControlsFromState();
    void processCurrentSource(true);
  });
  el.presetGrid.appendChild(btn);
}

for (const pal of PALETTE_PRESETS) {
  const opt = document.createElement('option');
  opt.value = pal.id;
  opt.textContent = pal.name;
  el.selPalette.appendChild(opt);
}

function renderPaletteSwatches() {
  const colors = state.movie ? paletteAt(state.movie, state.frameFloat) : [];
  el.paletteSwatches.innerHTML = colors
    .map((c, i) => `<div class="swatch" style="background:${c}" title="${i === 0 ? 'Background' : `Layer ${i}`}: ${c}"></div>`)
    .join('');
}

function updateAspectMatchedDimensions() {
  const dims = computeWorkingDimensions(
    state.sourceInfo.naturalWidth,
    state.sourceInfo.naturalHeight,
    state.settings.maxDimension,
  );
  state.settings.width = dims.width;
  state.settings.height = dims.height;
}

function syncControlsFromState() {
  updateAspectMatchedDimensions();
  const s = state.settings;
  refinement.value=String(s.refinement??0);
  budget.value=String(s.targetKB??0);
  el.rngBands.max=String(s.segmentation==='cel-bands'?6:s.segmentation==='ai-webgpu'?63:64);
  el.rngBands.min=String(s.segmentation==='color-cel'||s.segmentation==='cel-bands'?2:1);
  el.rngBands.disabled=s.engine==='layered';
  el.inpStart.value = String(s.startTime);
  el.inpDur.value = String(s.duration);
  el.selFps.value = String(s.fps);
  el.selRes.value = String(s.maxDimension);
  el.valGridDim.textContent = `${s.width}×${s.height}`;
  el.selSeg.value = s.segmentation;
  el.selAiModel.value = s.aiModel;
  el.rngThresh.value = String(s.threshold);
  el.valThresh.textContent = s.threshold < 0 ? 'Auto (Otsu)' : String(s.threshold);
  el.rngBands.value = String(s.bands);
  el.valBands.textContent = String(s.bands);
  el.rngBlur.value = String(s.preBlur);
  el.valBlur.textContent = String(s.preBlur);
  el.chkInvert.checked = s.invert;
  el.rngTemp.value = String(s.temporalSmooth);
  el.valTemp.textContent = s.temporalSmooth.toFixed(2);
  el.rngEps.value = String(s.simplifyEpsilon);
  el.valEps.textContent = `${s.simplifyEpsilon.toFixed(1)} px`;
  el.rngArea.value = String(s.minArea);
  el.valArea.textContent = String(s.minArea);
  el.selPrecision.value = String(s.precision);
  el.selPalette.value = s.paletteId;
  el.selBackdrop.value = state.backdrop;

  el.rowAiModel.style.display = s.segmentation === 'ai-webgpu' ? 'flex' : 'none';
  el.rowThreshold.style.display = s.segmentation === 'cel-bands' || s.segmentation === 'color-cel' ? 'none' : 'flex';
  el.rowBands.style.display =
    s.segmentation === 'color-cel' || s.segmentation === 'cel-bands' || s.segmentation === 'ai-webgpu'
      ? 'flex'
      : 'none';
  el.sourcePill.textContent = state.sourceInfo.codecInfo
    ? `${state.sourceInfo.name} (${state.sourceInfo.codecInfo})`
    : state.sourceInfo.name;
  renderPaletteSwatches();
}

function setProgress(visible: boolean, stage = '', pct = 0, detail = '') {
  el.progressOverlay.classList.toggle('hidden', !visible);
  el.progressOverlay.classList.toggle('compact', state.movie !== null);
  el.progressText.textContent = stage;
  el.progressBarFill.style.width = `${Math.round(Math.max(0, Math.min(1, pct)) * 100)}%`;
  el.progressDetail.textContent = detail;
}

function updateStatsUI() {
  const st = state.stats;
  if (!st || !state.movie) {
    el.statSize.textContent = '—';
    el.statScenes.textContent = '—';
    el.statBps.textContent = '—';
    el.statRatio.textContent = 'vs one SVG per frame: —';
    el.statFloppy.textContent = '—';
    el.statVerts.textContent = '—';
    el.statSpeed.textContent = 'Processed in —';
    return;
  }

  const target=state.settings.targetKB;
  el.statSize.textContent = formatBytes(st.binaryCompressedBytes) + (target ? (st.binaryCompressedBytes>target*1024?' · over target':' · within target'):'');
  const scenes = `${st.sceneCount} scene${st.sceneCount === 1 ? '' : 's'}`;
  el.statScenes.textContent =
    st.carriedShare === null ? scenes : `${scenes} · ${Math.round(st.carriedShare * 100)}% of shapes carried over`;
  el.statBps.textContent = `${(st.bytesPerSecond / 1024).toFixed(2)} KB/s`;
  el.statRatio.textContent = `${st.ratioVsRawSvg.toFixed(1)}× smaller than one SVG per frame`;
  el.statFloppy.textContent = formatDuration(st.amigaFloppySeconds);
  el.statVerts.textContent = `${Math.round(st.avgVerticesPerFrame)} verts/f`;
  el.statSpeed.textContent = `${st.frameCount} frames in ${Math.round(state.lastElapsedMs)} ms`;
  el.scrubber.max = String(Math.max(0, state.movie.frames.length - 0.01));
}

// ============================================================================
// Core Processing Pipeline
// ============================================================================
/** Applies the chosen palette to the current movie without tracing it again. */
function recolor() {
  if (!state.movie) return;
  applyPalette(state.movie, state.scenes, state.settings.paletteId);
  Object.assign(state, computeCompressionStats(state.movie));
}

let lastExtractKey = '';
let lastSource: MediaSourceInfo | null = null;

function showError(title: string, error: unknown) {
  console.error(error);
  const message = error instanceof Error ? error.message : String(error);
  setProgress(true, title, 1, message);
  setTimeout(() => {
    if (!state.busy) setProgress(false);
  }, 5000);
}

async function processCurrentSource(forceExtract = false) {
  if (state.sourceInfo.kind === '9f') {
    showError('Nothing to trace', 'A .9f file holds only shapes. Load a video or image to trace it.');
    return;
  }
  if (state.busy && state.abortController) {
    state.abortController.abort();
  }
  const ac = new AbortController();
  state.abortController = ac;
  state.busy = true;
  el.btnProcess.disabled = true;

  updateAspectMatchedDimensions();
  const s = {...state.settings};
  const source = state.sourceInfo;
  const extractKey = `${s.startTime}|${s.duration}|${s.fps}|${s.width}x${s.height}`;

  try {
    setProgress(true, 'Preparing frames…', 0.05);

    const seconds=state.sourceInfo.kind==='synthetic'?s.duration:Math.min(s.duration,Math.max(0,state.sourceInfo.duration-s.startTime));
    if(state.sourceInfo.kind!=='image' && s.width*s.height*s.fps*seconds>65_000_000) {
      throw Error('Clip exceeds the in-memory preview budget. Shorten the duration or reduce grid size or FPS.');
    }
    let extracted=state.extractedFrames;
    if (forceExtract || source !== lastSource || extractKey !== lastExtractKey || state.extractedFrames.length === 0) {
      if (state.sourceInfo.kind === 'synthetic') {
        extracted = generateSyntheticDancerFrames({
          duration: s.duration,
          fps: s.fps,
          width: s.width,
          height: s.height,
        });
      } else if (state.sourceInfo.kind === 'video' && state.loadedVideo) {
        extracted = await extractVideoFrames(
          state.loadedVideo,
          {
            startTime: s.startTime,
            duration: s.duration,
            fps: s.fps,
            width: s.width,
            height: s.height,
          },
          (stage, p, detail) => setProgress(true, stage, p * 0.35, detail),
          ac.signal,
        );
      } else if (state.sourceInfo.kind === 'image' && state.loadedImageUrl) {
        extracted = await extractImageFrames(state.loadedImageUrl, s.width, s.height);
      }
      ac.signal.throwIfAborted();
    }

    const output = await vectorize(
      extracted,
      s,
      (stage, p, detail) => setProgress(true, stage, 0.35 + p * 0.65, detail),
      ac.signal,
    );

    ac.signal.throwIfAborted();
    const scale=Math.max(1, Math.ceil(800/Math.max(s.width,s.height)));
    el.canvasVector.width=el.canvasSource.width=s.width*scale;
    el.canvasVector.height=el.canvasSource.height=s.height*scale;
    state.extractedFrames=extracted;
    lastExtractKey=extractKey;
    lastSource=source;
    // Keep the playhead where it was when only the look changed.
    if (state.movie?.frames.length !== output.movie.frames.length) state.frameFloat = 0;
    state.movie = output.movie;
    updateViewModeUI();
    state.masks = output.masks;
    state.scenes = output.scenes;
    state.stats = output.stats;
    state.compressedBinary = output.compressedBinary;
    state.lastElapsedMs = output.elapsedMs;
    if (state.settings.paletteId !== s.paletteId) recolor(); // Changed while tracing.

    renderPaletteSwatches();
    updateStatsUI();
    setProgress(false);
  } catch (err) {
    if (ac!==state.abortController) return;
    if ((err as Error).name !== 'AbortError') {
      state.busy = false;
      showError('Error', err);
    } else {
      setProgress(false);
    }
  } finally {
    if(ac===state.abortController){ state.busy = false; el.btnProcess.disabled = false; }
  }
}

function disposeLoadedVideo() {
  if (state.loadedVideo) {
    state.loadedVideo.dispose();
    state.loadedVideo = null;
  }
}

async function handleFile(file: File) {
  try {
    await openFile(file);
  } catch (err) {
    showError('Import Error', err);
  }
}

async function openFile(file: File) {
  const lower = file.name.toLowerCase();

  // Direct .9f playback import!
  if (lower.endsWith('.9f')) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const movie = await decode9F(bytes);
    const { stats, compressedBinary } = computeCompressionStats(movie);
    // Let go of the run in progress, so nothing it still reports reaches the new movie.
    state.abortController?.abort();
    state.abortController = null;
    state.busy = false;
    el.btnProcess.disabled = false;
    setProgress(false);
    disposeLoadedVideo();
    state.scenes = movie.frames.flatMap((f, start) =>
      !start || f.isKeyframe ? [{ start, palette: paletteAt(movie, start) }] : [],
    );
    state.movie = movie;
    state.stats = stats;
    state.compressedBinary = compressedBinary;
    state.extractedFrames = [];
    state.masks = [];
    state.sourceInfo = {
      kind: '9f',
      name: `.9f Stream: ${file.name}`,
      duration: movie.frames.length / Math.max(1, movie.fps),
      naturalWidth: movie.width,
      naturalHeight: movie.height,
      byteSize: file.size,
    };
    state.viewMode = 'vector';
    updateViewModeUI();
    const scale = Math.max(2, Math.floor(640 / movie.width));
    el.canvasVector.width = movie.width * scale;
    el.canvasVector.height = movie.height * scale;
    state.frameFloat = 0;
    syncControlsFromState();
    updateStatsUI();
    return;
  }

  if (file.type.startsWith('image/')) {
    const url = URL.createObjectURL(file);
    const info = await probeImage(url, `Image: ${file.name}`, file.size);
    disposeLoadedVideo();
    state.loadedImageUrl = url;
    state.sourceInfo = info;
    syncControlsFromState();
    await processCurrentSource(true);
    return;
  }

  // Video file via Mediabunny (MP4, MOV, WebM, MKV, MPEG-TS)
  setProgress(true, 'Probing video via Mediabunny…', 0.1, file.name);
  useVideo(await openVideoSource(file, file.name, file.size));
  await processCurrentSource(true);
}

function useVideo(handle: LoadedVideoHandle) {
  disposeLoadedVideo();
  state.loadedVideo = handle;
  state.loadedImageUrl = null;
  state.sourceInfo = handle.info;
  state.settings.startTime = 0;
  state.settings.duration = Math.min(state.settings.maxDimension>=1280?1:5, Math.max(1, Math.floor(handle.info.duration)));
  syncControlsFromState();
}

async function loadLocalInputFile(filename: string) {
  const url = `/local-input/${encodeURIComponent(filename)}`;
  try {
    if (/\.(png|jpe?g|webp)$/i.test(filename)) {
      const info = await probeImage(url, `Local: input/${filename}`);
      disposeLoadedVideo();
      state.loadedImageUrl = url;
      state.sourceInfo = info;
      syncControlsFromState();
    } else {
      setProgress(true, 'Probing video via Mediabunny…', 0.1, `input/${filename}`);
      useVideo(await openVideoSource(url, `input/${filename}`));
    }
    await processCurrentSource(true);
  } catch (err) {
    showError('Import Error', err);
  }
}

// Check for local ./input/ files exposed by vite.config.ts dev middleware
async function discoverLocalInputs() {
  if(!import.meta.env.DEV) return;
  try {
    const res = await fetch('/local-input/list.json');
    if (!res.ok) return;
    const data = (await res.json()) as { files?: string[] };
    state.localInputFiles = data.files ?? [];
    el.localInputSlot.innerHTML = '';
    for (const file of state.localInputFiles.slice(0, 3)) {
      const btn = document.createElement('button');
      btn.textContent = `📁 Load input/${file}`;
      btn.addEventListener('click', () => void loadLocalInputFile(file));
      el.localInputSlot.appendChild(btn);
    }
  } catch {
    // Static build without dev middleware; ignore cleanly
  }
}

// ============================================================================
// Event Wiring
// ============================================================================
el.dropzone.addEventListener('click', () => el.fileInput.click());
el.fileInput.addEventListener('change', () => {
  const file = el.fileInput.files?.[0];
  if (file) void handleFile(file);
  el.fileInput.value = '';
});

el.dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  el.dropzone.classList.add('dragover');
});
el.dropzone.addEventListener('dragleave', () => el.dropzone.classList.remove('dragover'));
el.dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  el.dropzone.classList.remove('dragover');
  const file = e.dataTransfer?.files?.[0];
  if (file) void handleFile(file);
});

el.btnLoadDemo.addEventListener('click', () => {
  disposeLoadedVideo();
  state.loadedImageUrl = null;
  state.sourceInfo = {
    kind: 'synthetic',
    name: 'Demo: 9 Fingers Dancer (Synthetic Loop)',
    duration: 4,
    naturalWidth: 320,
    naturalHeight: 200,
    byteSize: 0,
  };
  state.settings.startTime = 0;
  state.settings.duration = 4;
  syncControlsFromState();
  void processCurrentSource(true);
});

el.btnProcess.addEventListener('click', () => void processCurrentSource(false));
el.btnCancel.addEventListener('click', () => state.abortController?.abort());

// Setting controls
el.inpStart.addEventListener('change', () => {
  state.settings.startTime = Math.max(0, parseFloat(el.inpStart.value) || 0);
});
el.inpDur.addEventListener('change', () => {
  state.settings.duration = Math.max(0.5, Math.min(30, parseFloat(el.inpDur.value) || 4));
});
el.selFps.addEventListener('change', () => {
  state.settings.fps = parseInt(el.selFps.value, 10) || 12;
});
el.selRes.addEventListener('change', () => {
  state.settings.maxDimension = parseInt(el.selRes.value, 10) || 320;
  syncControlsFromState();
});

el.selSeg.addEventListener('change', () => {
  state.settings.engine='trace';
  for(const child of el.presetGrid.children) child.classList.remove('active');
  state.settings.segmentation = el.selSeg.value as SegmentationMode;
  state.settings.bands=Math.min(state.settings.segmentation==='cel-bands'?6:state.settings.segmentation==='ai-webgpu'?63:64,state.settings.bands);
  if (state.settings.segmentation === 'color-cel' && state.settings.bands < 4) {
    state.settings.bands = 24;
  } else if (state.settings.segmentation === 'cel-bands' && state.settings.bands < 2) {
    state.settings.bands = 4;
  }
  syncControlsFromState();
});
el.rngBlur.addEventListener('input', () => {
  state.settings.preBlur = parseInt(el.rngBlur.value, 10);
  el.valBlur.textContent = String(state.settings.preBlur);
});
el.selAiModel.addEventListener('change', () => {
  state.settings.aiModel = el.selAiModel.value as PipelineSettings['aiModel'];
});
el.rngThresh.addEventListener('input', () => {
  state.settings.threshold = parseInt(el.rngThresh.value, 10);
  el.valThresh.textContent = state.settings.threshold < 0 ? 'Auto (Otsu)' : String(state.settings.threshold);
});
el.rngBands.addEventListener('input', () => {
  state.settings.bands = parseInt(el.rngBands.value, 10);
  el.valBands.textContent = String(state.settings.bands);
});
el.chkInvert.addEventListener('change', () => {
  state.settings.invert = el.chkInvert.checked;
});
el.rngTemp.addEventListener('input', () => {
  state.settings.temporalSmooth = parseFloat(el.rngTemp.value);
  el.valTemp.textContent = state.settings.temporalSmooth.toFixed(2);
});
el.rngEps.addEventListener('input', () => {
  state.settings.simplifyEpsilon = parseFloat(el.rngEps.value);
  el.valEps.textContent = `${state.settings.simplifyEpsilon.toFixed(1)} px`;
});
el.rngArea.addEventListener('input', () => {
  state.settings.minArea = parseInt(el.rngArea.value, 10);
  el.valArea.textContent = String(state.settings.minArea);
});
el.selPrecision.addEventListener('change', () => {
  state.settings.precision = parseInt(el.selPrecision.value, 10) || 2;
});

// Anything in the sidebar that affects the trace re-runs it once the user settles.
let rerun = 0;
function scheduleRerun() {
  clearTimeout(rerun);
  rerun = window.setTimeout(() => {
    // A video export in progress goes first.
    if (el.btnExpVideo.disabled) scheduleRerun();
    else void processCurrentSource();
  }, 250);
}
for (const input of document.querySelectorAll<HTMLElement>('.sidebar input, .sidebar select')) {
  if ([el.fileInput, el.selPalette, el.selBackdrop].includes(input as never)) continue;
  input.addEventListener('change', () => {
    if (state.sourceInfo.kind !== '9f') scheduleRerun();
  });
}

// Live palette & backdrop switchers (instant—no re-vectorize needed!)
el.selPalette.addEventListener('change', () => {
  state.settings.paletteId = el.selPalette.value;
  const pal = getPalettePreset(state.settings.paletteId);
  state.backdrop = pal.backdrop;
  el.selBackdrop.value = state.backdrop;
  if (state.movie) {
    recolor();
    renderPaletteSwatches();
    updateStatsUI();
  } else {
    renderPaletteSwatches();
  }
});

el.selBackdrop.addEventListener('change', () => {
  state.backdrop = el.selBackdrop.value as BackdropMode;
});

// View & render toggles
function updateViewModeUI() {
  for (const btn of el.viewModeGroup.querySelectorAll('button')) {
    btn.classList.toggle('active', btn.dataset.view === state.viewMode);
  }
  const hasSource = state.extractedFrames.length > 0;
  for (const btn of el.viewModeGroup.querySelectorAll('button')) btn.disabled=!hasSource && btn.dataset.view!=='vector';
  diagnostics.hidden=!hasSource || !['wipe','error'].includes(state.viewMode);
  wipe.hidden=state.viewMode!=='wipe';
  el.canvasVector.classList.toggle('wipe',!wipe.hidden);
  el.boxSource.style.display = ['vector','wipe'].includes(state.viewMode) || !hasSource ? 'none' : 'flex';
  el.lblSource.textContent = state.viewMode === 'error' ? 'RGB error · brighter means larger' : state.viewMode === 'mask' ? 'Segmented Mask / Bands' : 'Source Frame';
}

el.viewModeGroup.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest('button');
  if (!btn?.dataset.view) return;
  state.viewMode = btn.dataset.view as ViewMode;
  updateViewModeUI();
});

const bindToggle = (btn: HTMLButtonElement, key: keyof Pick<AppState, 'interpolate' | 'smoothCurves' | 'motionTrails' | 'crtScanlines' | 'showVertices' | 'wireframe'>) => {
  btn.addEventListener('click', () => {
    state[key] = !state[key];
    btn.classList.toggle('active', state[key]);
  });
};
bindToggle(el.togInterp, 'interpolate');
bindToggle(el.togCurves, 'smoothCurves');
bindToggle(el.togTrails, 'motionTrails');
bindToggle(el.togCrt, 'crtScanlines');
bindToggle(el.togVerts, 'showVertices');
bindToggle(el.togWire, 'wireframe');

// Playback controls
function setPlaying(playing: boolean) {
  state.playing = playing;
  el.btnPlay.textContent = playing ? '⏸ Pause' : '▶ Play';
}
el.btnPlay.addEventListener('click', () => setPlaying(!state.playing));

// Space plays and pauses. The arrow keys step one frame.
document.addEventListener('keydown', (e) => {
  if ((e.target as HTMLElement).closest('input, select, button') || e.ctrlKey || e.metaKey || e.altKey) return;
  const count = state.movie?.frames.length;
  if (!count) return;
  if (e.key === ' ') setPlaying(!state.playing);
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    setPlaying(false);
    const step = e.key === 'ArrowRight' ? 1 : -1;
    state.frameFloat = (Math.round(state.frameFloat) + step + count) % count;
    el.scrubber.value = String(state.frameFloat);
  } else return;
  e.preventDefault();
});

el.scrubber.addEventListener('input', () => {
  state.frameFloat = parseFloat(el.scrubber.value) || 0;
});

el.selSpeed.addEventListener('change', () => {
  state.playbackRate = parseFloat(el.selSpeed.value) || 1;
});

// Export buttons
el.btnExp9f.addEventListener('click', () => {
  if (!state.compressedBinary) return;
  downloadBlob(new Blob([new Uint8Array(state.compressedBinary)], { type: 'application/octet-stream' }), '9fingers-movie.9f');
});

el.btnExpSvg.addEventListener('click', () => {
  if (!state.movie) return;
  const svg = exportStandaloneAnimatedSvg(state.movie, {
    smoothCurves: state.smoothCurves,
    interpolate: state.interpolate,
  });
  downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), '9fingers-animated-60fps.svg');
});

el.btnExpSmil.addEventListener('click', () => {
  if (!state.movie) return;
  const svg = exportPureSmilSvg(state.movie);
  downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), '9fingers-smil.svg');
});

el.btnExpFrame.addEventListener('click', () => {
  if (!state.movie) return;
  const idx = Math.floor(state.frameFloat) % state.movie.frames.length;
  const svg = exportSingleFrameSvg(state.movie, idx, state.smoothCurves);
  downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), `9fingers-frame-${idx}.svg`);
});

el.btnExpVideo.addEventListener('click', async () => {
  if (!state.movie || state.busy) return;
  const ac = new AbortController();
  state.abortController = ac;
  state.busy = true;
  el.btnExpVideo.disabled = true;

  const format = el.selExpFmt.value as VideoExportFormat;
  const fps = parseInt(el.selExpFps.value, 10) || 60;
  const scale = parseInt(el.selExpScale.value, 10) || 4;

  try {
    setProgress(true, `Initializing Mediabunny ${format.toUpperCase()} encoder…`, 0.02);
    const result = await exportVideoWithMediabunny(
      { ...state.movie }, // A palette change meanwhile must not reach this export.
      {
        format,
        fps,
        scale,
        loops: 1,
        quality: 'high',
        render: {
          interpolate: state.interpolate,
          smoothCurves: state.smoothCurves,
          wireframe: state.wireframe,
          showVertices: state.showVertices,
          crtScanlines: state.crtScanlines,
          motionTrails: state.motionTrails,
          backdrop: state.backdrop,
        },
      },
      (stage, p, detail) => setProgress(true, stage, p, detail),
      ac.signal,
    );

    downloadBlob(result.blob, result.filename);
    setProgress(
      true,
      `Exported ${result.filename}`,
      1,
      `${formatBytes(result.blob.size)} · ${result.codec} · ${result.frameCount} frames in ${Math.round(result.elapsedMs)} ms`,
    );
    setTimeout(() => setProgress(false), 1800);
  } catch (err) {
    if ((err as Error).name !== 'AbortError') {
      state.busy = false;
      showError('Export Error', err);
    } else if (ac === state.abortController) setProgress(false);
  } finally {
    if (ac === state.abortController) state.busy = false;
    el.btnExpVideo.disabled = false;
  }
});

// ============================================================================
// 60 FPS Render Loop
// ============================================================================
let lastRaf = performance.now();

let measuredFrame=-1;
let measuredPalette:string[]=[];
let shownPalette: string[] = [];
let heatmap:ImageData;
function renderLoop(now: number) {
  const dt = Math.min(0.1, (now - lastRaf) / 1000);
  lastRaf = now;

  if (state.movie && state.movie.frames.length > 0) {
    const count = state.movie.frames.length;
    if (state.playing && count > 1) {
      state.frameFloat = (state.frameFloat + dt * state.movie.fps * state.playbackRate) % count;
      el.scrubber.value = state.frameFloat.toFixed(2);
    }

    const palette = paletteAt(state.movie, state.frameFloat);
    if (palette !== shownPalette) {
      shownPalette = palette;
      renderPaletteSwatches();
    }
    const comparing=!diagnostics.hidden;
    const { contourCount, vertexCount } = renderVectorFrame(vecCtx, state.movie, comparing?Math.floor(state.frameFloat):state.frameFloat, {
      interpolate: !comparing && state.interpolate,
      smoothCurves: state.smoothCurves,
      wireframe: state.wireframe,
      showVertices: state.showVertices,
      crtScanlines: state.crtScanlines,
      motionTrails: state.motionTrails,
      backdrop: state.backdrop,
      clockSec: now / 1000,
    });

    const curSec = state.frameFloat / Math.max(1, state.movie.fps);
    const totSec = count / Math.max(1, state.movie.fps);
    el.timecode.textContent = `${curSec.toFixed(2)}s / ${totSec.toFixed(2)}s`;
    el.lblVector.textContent = `Vector (${contourCount} contours · ${vertexCount} verts${state.interpolate && !comparing ? ' · 60fps morph' : ''})`;

    // Render left source / mask panel if visible
    const frameIdx = Math.floor(state.frameFloat) % count;
    if (state.viewMode !== 'vector' && state.extractedFrames[frameIdx]) {
      const ext = state.extractedFrames[frameIdx];
      offscreenMaskCanvas.width = ext.imageData.width;
      offscreenMaskCanvas.height = ext.imageData.height;

      if(comparing && (measuredFrame!==frameIdx || measuredPalette!==palette)) {
        measuredFrame=frameIdx;
        measuredPalette=palette;
        const {width:w,height:h,frames}=state.movie;
        const previous=frameIdx>0 && !frames[frameIdx].isKeyframe ? {source:state.extractedFrames[frameIdx-1].imageData.data,
          labels:rasterize(frames[frameIdx-1].contours,w,h)} : undefined;
        const m=measure(ext.imageData.data,rasterize(frames[frameIdx].contours,w,h),palette,w,previous);
        const pct=(v:number|null)=>v===null?'—':(v*100).toFixed(1)+'%';
        quality.value='Keyframe '+(frameIdx+1)+' · RGB RMSE '+m.rmse.toFixed(1)+' / 255 · Edges retained '+pct(m.edgeRecall)+' · Static pixels changed '+pct(m.flicker);
        heatmap=new ImageData(w,h);
        m.heat.forEach((v,i)=>{
          heatmap.data[4*i]=v*4; heatmap.data[4*i+1]=v*3-100;
          heatmap.data[4*i+2]=v; heatmap.data[4*i+3]=255;
        });
      }
      if(state.viewMode==='error') {
        offscreenMaskCtx.putImageData(heatmap,0,0);
      } else if (state.viewMode === 'mask' && state.masks[frameIdx]) {
        const seg = state.masks[frameIdx];
        const img = offscreenMaskCtx.createImageData(seg.width, seg.height);
        const rgbPal = palette.map((hex) => {
          const n = parseInt(hex.slice(1), 16);
          return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
        });
        for (let i = 0; i < seg.labels.length; i++) {
          const rgb = rgbPal[seg.labels[i]] ?? rgbPal[0];
          const o = i * 4;
          img.data[o] = rgb[0];
          img.data[o + 1] = rgb[1];
          img.data[o + 2] = rgb[2];
          img.data[o + 3] = 255;
        }
        offscreenMaskCtx.putImageData(img, 0, 0);
      } else {
        offscreenMaskCtx.putImageData(ext.imageData, 0, 0);
      }

      if(state.viewMode==='wipe') {
        const {width,height}=el.canvasVector;
        const x=width*Number(wipe.value)/100;
        vecCtx.save();vecCtx.beginPath();vecCtx.rect(0,0,x,height);vecCtx.clip();
        vecCtx.drawImage(offscreenMaskCanvas,0,0,width,height);vecCtx.restore();
        vecCtx.fillStyle='#fff';vecCtx.fillRect(x,0,2,height);
        el.lblVector.textContent='Source  /  Vector · drag the slider below';
      }
      srcCtx.imageSmoothingEnabled = false;
      srcCtx.drawImage(offscreenMaskCanvas, 0, 0, el.canvasSource.width, el.canvasSource.height);
    }
  }

  requestAnimationFrame(renderLoop);
}

// ============================================================================
// Boot
// ============================================================================
syncControlsFromState();
updateViewModeUI();
void discoverLocalInputs();
void processCurrentSource(true);
requestAnimationFrame(renderLoop);

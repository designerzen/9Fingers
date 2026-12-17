import './style.css';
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
  extractImageFrames,
  extractVideoFrames,
  generateSyntheticDancerFrames,
  probeVideo,
  type MediaSourceInfo,
} from './engine/videoIngest';
import { runVectorPipeline } from './engine/pipeline';
import { decode9F, computeCompressionStats } from './engine/codec';
import {
  exportPureSmilSvg,
  exportSingleFrameSvg,
  exportStandaloneAnimatedSvg,
} from './engine/exporters';
import { renderVectorFrame } from './engine/renderer';
import type { SegmentedFrame } from './engine/segmentation';

type ViewMode = 'vector' | 'split' | 'mask';

interface AppState {
  settings: PipelineSettings;
  sourceInfo: MediaSourceInfo;
  loadedVideo: HTMLVideoElement | null;
  loadedImageUrl: string | null;
  extractedFrames: ExtractedFrame[];
  segmentedFrames: SegmentedFrame[];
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
  segmentedFrames: [],
  movie: null,
  stats: null,
  compressedBinary: null,
  lastElapsedMs: 0,
  playing: true,
  frameFloat: 0,
  playbackRate: 1,
  viewMode: 'split',
  interpolate: true,
  smoothCurves: true,
  wireframe: false,
  showVertices: false,
  crtScanlines: true,
  motionTrails: true,
  backdrop: 'spaceballs-bars',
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
      <span class="badge">2026 WebGPU + .9f Vector Codec</span>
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
          <span class="hint">MP4 / WebM / PNG / .9f</span>
        </div>
        <div id="dropzone" class="dropzone">
          <p>Drop a video, image, or <code>.9f</code> file here — or click to browse</p>
          <input id="file-input" type="file" accept="video/*,image/*,.9f" hidden />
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
              <option value="24">24 fps (Cinema)</option>
            </select>
          </div>
          <div class="field">
            <div class="field-row"><label for="sel-res">Grid Size</label></div>
            <select id="sel-res">
              <option value="256x160">256×160 (Tiny)</option>
              <option value="320x200" selected>320×200 (Amiga)</option>
              <option value="320x240">320×240 (4:3)</option>
              <option value="480x300">480×300 (HD)</option>
            </select>
          </div>
        </div>
      </section>

      <!-- Presets -->
      <section class="card">
        <div class="card-title"><span>2. Quick Style Presets</span></div>
        <div id="preset-grid" class="preset-grid"></div>
      </section>

      <!-- Segmentation -->
      <section class="card">
        <div class="card-title"><span>3. Rotoscope Segmentation</span></div>
        <div class="field">
          <label for="sel-seg">Method</label>
          <select id="sel-seg">
            <option value="luma-silhouette">Luma Silhouette (Instant / High-Contrast)</option>
            <option value="ai-webgpu">AI Subject Cutout (WebGPU / Transformers.js)</option>
            <option value="cel-bands">Multi-Band Cel Posterize (Another World)</option>
            <option value="diff-key">Background Difference Key</option>
          </select>
        </div>
        <div class="field" id="row-ai-model" style="display:none;">
          <label for="sel-ai-model">In-Browser AI Model</label>
          <select id="sel-ai-model">
            <option value="Xenova/modnet">MODNet (Fast, ~25MB, Portrait/Dancer)</option>
            <option value="briaai/RMBG-1.4">RMBG-1.4 (General Objects, ~45MB)</option>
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
            <label for="rng-bands">Tone Bands</label>
            <span id="val-bands" class="val">1</span>
          </div>
          <input id="rng-bands" type="range" min="1" max="4" step="1" value="1" />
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
            <span id="val-eps" class="val">2.0 px</span>
          </div>
          <input id="rng-eps" type="range" min="0.6" max="6" step="0.2" value="2.0" />
        </div>
        <div class="field">
          <div class="field-row">
            <label for="rng-area">Min Island Area</label>
            <span id="val-area" class="val">36 px²</span>
          </div>
          <input id="rng-area" type="range" min="8" max="200" step="4" value="36" />
        </div>
        <div class="field">
          <div class="field-row">
            <label for="rng-smooth">Chaikin Corner Smoothing</label>
            <span id="val-smooth" class="val">1 pass</span>
          </div>
          <input id="rng-smooth" type="range" min="0" max="2" step="1" value="1" />
        </div>
        <label class="checkbox-row">
          <span>Morph Vertex Lock (Continuous P-Frames)</span>
          <input id="chk-morph-lock" type="checkbox" checked />
        </label>
        <div class="field" id="row-morph-verts">
          <div class="field-row">
            <label for="rng-morph-verts">Vertices / Contour</label>
            <span id="val-morph-verts" class="val">48</span>
          </div>
          <input id="rng-morph-verts" type="range" min="16" max="96" step="4" value="48" />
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
          <button data-view="mask">Mask Debug</button>
        </div>
        <div class="btn-group">
          <button id="tog-interp" class="active" title="Interpolate vertices at 60fps between vector keyframes">60fps Morph</button>
          <button id="tog-curves" class="active" title="Quadratic midpoint smoothing on playback">Smooth Curves</button>
          <button id="tog-trails" class="active" title="Spaceballs chromatic echo trails">Echo Trails</button>
          <button id="tog-crt" class="active" title="Subtle Amiga CRT scanlines">CRT</button>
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

      <div class="playback-bar">
        <button id="btn-play">⏸ Pause</button>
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
          <div id="stat-raw-bin" class="sub">Uncompressed: —</div>
        </div>
        <div class="stat-card">
          <div class="k">Vector Bitrate</div>
          <div id="stat-bps" class="v ok">—</div>
          <div id="stat-ratio" class="sub">vs legacy SVGs: —</div>
        </div>
        <div class="stat-card">
          <div class="k">Amiga 880 KB Floppy</div>
          <div id="stat-floppy" class="v">—</div>
          <div class="sub">would fit on 1 disk!</div>
        </div>
        <div class="stat-card">
          <div class="k">Geometry Budget</div>
          <div id="stat-verts" class="v">—</div>
          <div id="stat-speed" class="sub">Processed in —</div>
        </div>
      </div>

      <div class="export-bar">
        <span class="hint">Export continuous vector movie:</span>
        <div class="export-buttons">
          <button id="btn-exp-9f" class="accent">⬇ .9f Binary</button>
          <button id="btn-exp-svg" class="primary">⬇ Standalone 60fps .svg</button>
          <button id="btn-exp-smil">⬇ Pure SMIL .svg (Zero-JS)</button>
          <button id="btn-exp-frame">⬇ Current Frame .svg</button>
          <button id="btn-exp-webm">⏺ Record .webm Loop</button>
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
  selSeg: document.getElementById('sel-seg') as HTMLSelectElement,
  rowAiModel: document.getElementById('row-ai-model') as HTMLDivElement,
  selAiModel: document.getElementById('sel-ai-model') as HTMLSelectElement,
  rowThreshold: document.getElementById('row-threshold') as HTMLDivElement,
  rngThresh: document.getElementById('rng-thresh') as HTMLInputElement,
  valThresh: document.getElementById('val-thresh') as HTMLSpanElement,
  rowBands: document.getElementById('row-bands') as HTMLDivElement,
  rngBands: document.getElementById('rng-bands') as HTMLInputElement,
  valBands: document.getElementById('val-bands') as HTMLSpanElement,
  chkInvert: document.getElementById('chk-invert') as HTMLInputElement,
  rngTemp: document.getElementById('rng-temp') as HTMLInputElement,
  valTemp: document.getElementById('val-temp') as HTMLSpanElement,
  rngEps: document.getElementById('rng-eps') as HTMLInputElement,
  valEps: document.getElementById('val-eps') as HTMLSpanElement,
  rngArea: document.getElementById('rng-area') as HTMLInputElement,
  valArea: document.getElementById('val-area') as HTMLSpanElement,
  rngSmooth: document.getElementById('rng-smooth') as HTMLInputElement,
  valSmooth: document.getElementById('val-smooth') as HTMLSpanElement,
  chkMorphLock: document.getElementById('chk-morph-lock') as HTMLInputElement,
  rowMorphVerts: document.getElementById('row-morph-verts') as HTMLDivElement,
  rngMorphVerts: document.getElementById('rng-morph-verts') as HTMLInputElement,
  valMorphVerts: document.getElementById('val-morph-verts') as HTMLSpanElement,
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
  statRawBin: document.getElementById('stat-raw-bin') as HTMLDivElement,
  statBps: document.getElementById('stat-bps') as HTMLDivElement,
  statRatio: document.getElementById('stat-ratio') as HTMLDivElement,
  statFloppy: document.getElementById('stat-floppy') as HTMLDivElement,
  statVerts: document.getElementById('stat-verts') as HTMLDivElement,
  statSpeed: document.getElementById('stat-speed') as HTMLDivElement,
  btnExp9f: document.getElementById('btn-exp-9f') as HTMLButtonElement,
  btnExpSvg: document.getElementById('btn-exp-svg') as HTMLButtonElement,
  btnExpSmil: document.getElementById('btn-exp-smil') as HTMLButtonElement,
  btnExpFrame: document.getElementById('btn-exp-frame') as HTMLButtonElement,
  btnExpWebm: document.getElementById('btn-exp-webm') as HTMLButtonElement,
};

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
    Object.assign(state.settings, preset.patch);
    const pal = getPalettePreset(state.settings.paletteId);
    state.backdrop = pal.backdrop;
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
  const pal = getPalettePreset(state.settings.paletteId);
  el.paletteSwatches.innerHTML = pal.colors
    .map((c, i) => `<div class="swatch" style="background:${c}" title="${i === 0 ? 'Background' : `Band ${i}`}: ${c}"></div>`)
    .join('');
}

function syncControlsFromState() {
  const s = state.settings;
  el.inpStart.value = String(s.startTime);
  el.inpDur.value = String(s.duration);
  el.selFps.value = String(s.fps);
  el.selRes.value = `${s.width}x${s.height}`;
  el.selSeg.value = s.segmentation;
  el.selAiModel.value = s.aiModel;
  el.rngThresh.value = String(s.threshold);
  el.valThresh.textContent = s.threshold < 0 ? 'Auto (Otsu)' : String(s.threshold);
  el.rngBands.value = String(s.bands);
  el.valBands.textContent = String(s.bands);
  el.chkInvert.checked = s.invert;
  el.rngTemp.value = String(s.temporalSmooth);
  el.valTemp.textContent = s.temporalSmooth.toFixed(2);
  el.rngEps.value = String(s.simplifyEpsilon);
  el.valEps.textContent = `${s.simplifyEpsilon.toFixed(1)} px`;
  el.rngArea.value = String(s.minArea);
  el.valArea.textContent = `${s.minArea} px²`;
  el.rngSmooth.value = String(s.smoothPasses);
  el.valSmooth.textContent = `${s.smoothPasses} pass${s.smoothPasses === 1 ? '' : 'es'}`;
  el.chkMorphLock.checked = s.morphLock;
  el.rngMorphVerts.value = String(s.morphVertices);
  el.valMorphVerts.textContent = String(s.morphVertices);
  el.selPalette.value = s.paletteId;
  el.selBackdrop.value = state.backdrop;

  el.rowAiModel.style.display = s.segmentation === 'ai-webgpu' ? 'flex' : 'none';
  el.rowThreshold.style.display = s.segmentation === 'cel-bands' ? 'none' : 'flex';
  el.rowBands.style.display = s.segmentation === 'cel-bands' || s.segmentation === 'ai-webgpu' ? 'flex' : 'none';
  el.rowMorphVerts.style.display = s.morphLock ? 'flex' : 'none';
  el.sourcePill.textContent = state.sourceInfo.name;
  renderPaletteSwatches();
}

function setProgress(visible: boolean, stage = '', pct = 0, detail = '') {
  el.progressOverlay.classList.toggle('hidden', !visible);
  el.progressText.textContent = stage;
  el.progressBarFill.style.width = `${Math.round(Math.max(0, Math.min(1, pct)) * 100)}%`;
  el.progressDetail.textContent = detail;
}

function updateStatsUI() {
  const st = state.stats;
  if (!st || !state.movie) {
    el.statSize.textContent = '—';
    el.statRawBin.textContent = 'Uncompressed: —';
    el.statBps.textContent = '—';
    el.statRatio.textContent = 'vs legacy SVGs: —';
    el.statFloppy.textContent = '—';
    el.statVerts.textContent = '—';
    el.statSpeed.textContent = 'Processed in —';
    return;
  }

  el.statSize.textContent = formatBytes(st.binaryCompressedBytes);
  el.statRawBin.textContent = `Raw .9f: ${formatBytes(st.binaryUncompressedBytes)}`;
  el.statBps.textContent = `${(st.bytesPerSecond / 1024).toFixed(2)} KB/s`;
  el.statRatio.textContent = `${st.ratioVsRawSvg.toFixed(1)}× smaller than ${formatBytes(st.rawSvgBytes)} SVGs`;
  el.statFloppy.textContent = formatDuration(st.amigaFloppySeconds);
  el.statVerts.textContent = `${Math.round(st.avgVerticesPerFrame)} verts/f`;
  el.statSpeed.textContent = `${st.frameCount} frames in ${Math.round(state.lastElapsedMs)} ms`;
  el.scrubber.max = String(Math.max(0, state.movie.frames.length - 0.01));
}

// ============================================================================
// Core Processing Pipeline
// ============================================================================
let lastExtractKey = '';

async function processCurrentSource(forceExtract = false) {
  if (state.busy && state.abortController) {
    state.abortController.abort();
  }
  const ac = new AbortController();
  state.abortController = ac;
  state.busy = true;
  el.btnProcess.disabled = true;

  const s = state.settings;
  const extractKey = `${state.sourceInfo.kind}|${state.sourceInfo.name}|${s.startTime}|${s.duration}|${s.fps}|${s.width}x${s.height}`;

  try {
    setProgress(true, 'Preparing frames…', 0.05);

    if (forceExtract || extractKey !== lastExtractKey || state.extractedFrames.length === 0) {
      if (state.sourceInfo.kind === 'synthetic') {
        state.extractedFrames = generateSyntheticDancerFrames({
          duration: s.duration,
          fps: s.fps,
          width: s.width,
          height: s.height,
        });
      } else if (state.sourceInfo.kind === 'video' && state.loadedVideo) {
        state.extractedFrames = await extractVideoFrames(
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
        state.extractedFrames = await extractImageFrames(state.loadedImageUrl, s.width, s.height);
      }
      lastExtractKey = extractKey;
    }

    // Resize display canvases cleanly to 2× working resolution (crisp high-DPI vector output)
    const displayScale = Math.max(2, Math.floor(640 / s.width));
    el.canvasVector.width = s.width * displayScale;
    el.canvasVector.height = s.height * displayScale;
    el.canvasSource.width = s.width * displayScale;
    el.canvasSource.height = s.height * displayScale;

    const output = await runVectorPipeline(
      state.extractedFrames,
      s,
      (stage, p, detail) => setProgress(true, stage, 0.35 + p * 0.65, detail),
      ac.signal,
    );

    state.movie = output.movie;
    state.segmentedFrames = output.segmented;
    state.stats = output.stats;
    state.compressedBinary = output.compressedBinary;
    state.lastElapsedMs = output.elapsedMs;
    state.frameFloat = 0;

    updateStatsUI();
    setProgress(false);
  } catch (err) {
    if ((err as Error).name !== 'AbortError') {
      console.error(err);
      setProgress(true, 'Error', 1, (err as Error).message || String(err));
      setTimeout(() => setProgress(false), 3200);
    } else {
      setProgress(false);
    }
  } finally {
    state.busy = false;
    el.btnProcess.disabled = false;
  }
}

async function handleFile(file: File) {
  const lower = file.name.toLowerCase();

  // Direct .9f playback import!
  if (lower.endsWith('.9f')) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const movie = await decode9F(bytes);
    const { stats, compressedBinary } = await computeCompressionStats(movie);
    state.movie = movie;
    state.stats = stats;
    state.compressedBinary = compressedBinary;
    state.extractedFrames = [];
    state.segmentedFrames = [];
    state.sourceInfo = {
      kind: 'synthetic',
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

  const url = URL.createObjectURL(file);

  if (file.type.startsWith('image/')) {
    state.loadedVideo = null;
    state.loadedImageUrl = url;
    state.sourceInfo = {
      kind: 'image',
      name: `Image: ${file.name}`,
      duration: 1,
      naturalWidth: 320,
      naturalHeight: 200,
      byteSize: file.size,
      url,
    };
    syncControlsFromState();
    await processCurrentSource(true);
    return;
  }

  // Video file
  const { video, info } = await probeVideo(url, file.name, file.size);
  state.loadedVideo = video;
  state.loadedImageUrl = null;
  state.sourceInfo = info;
  state.settings.startTime = 0;
  state.settings.duration = Math.min(5, Math.max(1, Math.floor(info.duration)));
  syncControlsFromState();
  await processCurrentSource(true);
}

async function loadLocalInputFile(filename: string) {
  const url = `/local-input/${encodeURIComponent(filename)}`;
  if (/\.(png|jpe?g|webp)$/i.test(filename)) {
    state.loadedVideo = null;
    state.loadedImageUrl = url;
    state.sourceInfo = {
      kind: 'image',
      name: `Local: input/${filename}`,
      duration: 1,
      naturalWidth: 320,
      naturalHeight: 200,
      byteSize: 0,
      url,
    };
  } else {
    const { video, info } = await probeVideo(url, `input/${filename}`);
    state.loadedVideo = video;
    state.loadedImageUrl = null;
    state.sourceInfo = info;
    state.settings.startTime = 0;
    state.settings.duration = Math.min(4, Math.max(1, Math.floor(info.duration)));
  }
  syncControlsFromState();
  await processCurrentSource(true);
}

// Check for local ./input/ files exposed by vite.config.ts dev middleware
async function discoverLocalInputs() {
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
  state.loadedVideo = null;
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
  const [w, h] = el.selRes.value.split('x').map((v) => parseInt(v, 10));
  state.settings.width = w || 320;
  state.settings.height = h || 200;
});

el.selSeg.addEventListener('change', () => {
  state.settings.segmentation = el.selSeg.value as SegmentationMode;
  if (state.settings.segmentation === 'cel-bands' && state.settings.bands < 2) {
    state.settings.bands = 3;
  }
  syncControlsFromState();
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
  el.valArea.textContent = `${state.settings.minArea} px²`;
});
el.rngSmooth.addEventListener('input', () => {
  state.settings.smoothPasses = parseInt(el.rngSmooth.value, 10);
  el.valSmooth.textContent = `${state.settings.smoothPasses} pass${state.settings.smoothPasses === 1 ? '' : 'es'}`;
});
el.chkMorphLock.addEventListener('change', () => {
  state.settings.morphLock = el.chkMorphLock.checked;
  syncControlsFromState();
});
el.rngMorphVerts.addEventListener('input', () => {
  state.settings.morphVertices = parseInt(el.rngMorphVerts.value, 10);
  el.valMorphVerts.textContent = String(state.settings.morphVertices);
});

// Live palette & backdrop switchers (instant—no re-vectorize needed!)
el.selPalette.addEventListener('change', () => {
  state.settings.paletteId = el.selPalette.value;
  const pal = getPalettePreset(state.settings.paletteId);
  state.backdrop = pal.backdrop;
  el.selBackdrop.value = state.backdrop;
  renderPaletteSwatches();
  if (state.movie) {
    state.movie.palette = pal.colors.slice();
    void computeCompressionStats(state.movie).then(({ stats, compressedBinary }) => {
      state.stats = stats;
      state.compressedBinary = compressedBinary;
      updateStatsUI();
    });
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
  el.boxSource.style.display = state.viewMode === 'vector' || !hasSource ? 'none' : 'flex';
  el.lblSource.textContent = state.viewMode === 'mask' ? 'Segmented Mask / Bands' : 'Source Frame';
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
el.btnPlay.addEventListener('click', () => {
  state.playing = !state.playing;
  el.btnPlay.textContent = state.playing ? '⏸ Pause' : '▶ Play';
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

el.btnExpSvg.addEventListener('click', async () => {
  if (!state.movie) return;
  const svg = await exportStandaloneAnimatedSvg(state.movie, {
    smoothCurves: state.smoothCurves,
    interpolate: state.interpolate,
  });
  downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), '9fingers-animated-60fps.svg');
});

el.btnExpSmil.addEventListener('click', () => {
  if (!state.movie) return;
  const svg = exportPureSmilSvg(state.movie, state.settings.morphVertices);
  downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), '9fingers-smil.svg');
});

el.btnExpFrame.addEventListener('click', () => {
  if (!state.movie) return;
  const idx = Math.floor(state.frameFloat) % state.movie.frames.length;
  const svg = exportSingleFrameSvg(state.movie, idx);
  downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), `9fingers-frame-${idx}.svg`);
});

el.btnExpWebm.addEventListener('click', async () => {
  if (!state.movie || typeof MediaRecorder === 'undefined') return;
  const durationMs = Math.max(1000, (state.movie.frames.length / Math.max(1, state.movie.fps)) * 1000);
  const stream = el.canvasVector.captureStream(60);
  const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
    ? 'video/webm;codecs=vp9'
    : 'video/webm';
  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 4_000_000 });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data.size > 0) chunks.push(ev.data);
  };
  const prevPlaying = state.playing;
  state.frameFloat = 0;
  state.playing = true;
  el.btnExpWebm.disabled = true;
  el.btnExpWebm.textContent = '⏺ Recording…';

  recorder.start();
  await new Promise((r) => setTimeout(r, durationMs + 120));
  await new Promise<void>((resolve) => {
    recorder.onstop = () => resolve();
    recorder.stop();
  });

  state.playing = prevPlaying;
  el.btnExpWebm.disabled = false;
  el.btnExpWebm.textContent = '⏺ Record .webm Loop';
  downloadBlob(new Blob(chunks, { type: mimeType }), '9fingers-loop.webm');
});

// ============================================================================
// 60 FPS Render Loop
// ============================================================================
let lastRaf = performance.now();

function renderLoop(now: number) {
  const dt = Math.min(0.1, (now - lastRaf) / 1000);
  lastRaf = now;

  if (state.movie && state.movie.frames.length > 0) {
    const count = state.movie.frames.length;
    if (state.playing && count > 1) {
      state.frameFloat = (state.frameFloat + dt * state.movie.fps * state.playbackRate) % count;
      el.scrubber.value = state.frameFloat.toFixed(2);
    }

    const { contourCount, vertexCount } = renderVectorFrame(vecCtx, state.movie, state.frameFloat, {
      interpolate: state.interpolate,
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
    el.lblVector.textContent = `Vector (${contourCount} contours · ${vertexCount} verts${state.interpolate ? ' · 60fps morph' : ''})`;

    // Render left source / mask panel if visible
    const frameIdx = Math.floor(state.frameFloat) % count;
    if (state.viewMode !== 'vector' && state.extractedFrames[frameIdx]) {
      const ext = state.extractedFrames[frameIdx];
      offscreenMaskCanvas.width = ext.imageData.width;
      offscreenMaskCanvas.height = ext.imageData.height;

      if (state.viewMode === 'mask' && state.segmentedFrames[frameIdx]) {
        const seg = state.segmentedFrames[frameIdx];
        const img = offscreenMaskCtx.createImageData(seg.width, seg.height);
        const pal = state.movie.palette;
        const rgbPal = pal.map((hex) => {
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

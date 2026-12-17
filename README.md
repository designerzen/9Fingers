# 9Fingers Studio (2026)

A 100% browser-native **continuous vector movie studio** inspired by Spaceballs’ iconic 1993 Amiga demo ***9 Fingers*** and Eric Chahi’s ***Another World***.

Turn any video or image into ultra-compressed, 60fps continuously morphing vector movies—with zero backend servers.

## What’s New in the 2026 Rebuild

- **100% Client-Side (Vite + TypeScript + WebGPU):** No Nuxt 2 / Koa / FFmpeg server needed.
- **In-Browser WebGPU AI Rotoscoping:** Uses `@huggingface/transformers` (`Xenova/modnet` & `briaai/RMBG-1.4`) on WebGPU (with automatic WASM fallback), plus instant zero-download **Luma Silhouette**, **Multi-Band Cel**, and **Background Difference Key** modes.
- **Motion tracking** uses local block matching, contour overlap and cyclic vertex alignment. You can lock vertex counts for silhouettes.
- **Vector compression** writes `9FV2` with up to 64 colours, static track references, spatial and temporal deltas, and optional gzip wrapping. This studio also reads `9FV1`. Older players need updating to open new movies.
- **Mediabunny WebCodecs Import & Offline Video Export:** Demuxes & decodes MP4, MOV, WebM, MKV, and MPEG-TS frame-accurately via `mediabunny` (`CanvasSink`), and exports crisp upscaled 30/60fps **MP4 (H.264/HEVC/AV1)**, **WebM (VP9/AV1, including transparent alpha)**, and **MOV** videos faster than realtime (`CanvasSource` + `BufferTarget`).
- **Multiple Vector Exports:**
  - `.9f` binary stream (drag & drop right back into the studio to play)
  - **Standalone 60fps Animated `.svg`** (single self-contained SVG with embedded `.9f` payload)
  - **Pure SMIL `.svg`** (zero-JavaScript declarative `<animate>` morphing)
  - Current-frame `.svg`

> The original 2019 Nuxt 2 / `primitive.js` / `potrace` prototype is preserved intact under [`legacy/`](./legacy/).

## Quick Start

```bash
npm install
npm run dev
```

Open the local Vite URL in Chrome or Edge (WebGPU-enabled for AI cutout mode). Any video/image placed in `./input/` (such as `input/test.mp4`) automatically appears as a one-click load button in the top bar during `npm run dev`.

## Choosing a look

Start with the default 12-colour trace. **Compare** lets you drag across the image. **Error map** highlights the largest RGB differences. Both views compare integer keyframes. Metrics use the polygon fills before strokes, curves, trails and other display effects.

- **Faithful** uses a 640px grid and two refinement passes. **Ultra** uses 1280px and sets the clip length to one second. The studio holds frames in memory and limits a run to 65 million input pixels.
- **Classic** uses eight colours. **Floppy** uses four colours and targets 880 KiB. Set **Target KiB** to zero to disable the target. Up to five retries trade detail for a smaller compressed stream. The size readout flags missed targets.
- **Primitive** tests diagonal splits and mutated subdivisions against source pixels. WebGPU calculates colour sums when available, with a CPU fallback.
- **Illustration** rounds traced outlines. **Layered** downloads a segmentation model and reserves ten colours for the subject and six for the background. The 9 Fingers presets isolate silhouettes.

RGB RMSE measures reconstruction error on a 0–255 scale. Edges retained counts source neighbour pairs with summed RGB differences over 90 that cross a reconstructed colour boundary. Static pixels changed counts label changes where the summed source difference between frames is below 12. Compare settings on the same grid and clip.

## Scripts

- `npm run dev` — Start the Vite studio dev server
- `npm run build` — Type-check and build production bundle to `dist/`
- `npm test` — Run Vitest unit tests for vectorization, continuity, `.9f` codec, and SVG exporters

# 9Fingers Studio (2026)

A 100% browser-native **continuous vector movie studio** inspired by Spaceballs’ iconic 1993 Amiga demo ***9 Fingers*** and Eric Chahi’s ***Another World***.

Turn any video or image into ultra-compressed, 60fps continuously morphing vector movies—with zero backend servers.

## What’s New in the 2026 Rebuild

- **100% Client-Side (Vite + TypeScript + WebGPU):** No Nuxt 2 / Koa / FFmpeg server needed.
- **In-Browser WebGPU AI Rotoscoping:** Uses `@huggingface/transformers` (`Xenova/modnet` & `briaai/RMBG-1.4`) on WebGPU (with automatic WASM fallback), plus instant zero-download **Luma Silhouette**, **Multi-Band Cel**, and **Background Difference Key** modes.
- **Exact Marching Squares + Temporal Continuity:** Extracts clean polygons with interior holes (`evenodd` parity fill—matching the Amiga Blitter!), matches contours across frames, locks vertex counts, and solves optimal cyclic vertex alignment so shapes morph smoothly at 60 FPS without twisting or flickering.
- **Ultra-Compressed `.9f` Binary Vector Codec (`9FV1` / `9FGZ`):** Quantized integer grid, 4-bit indexed Amiga palettes, spatial ZigZag-LEB128 perimeter deltas on I-frames, **temporal vertex deltas on P-frames**, and native `CompressionStream('gzip')`—typically **10×–30× smaller** than frame-by-frame SVGs.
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

## Scripts

- `npm run dev` — Start the Vite studio dev server
- `npm run build` — Type-check and build production bundle to `dist/`
- `npm test` — Run Vitest unit tests for vectorization, continuity, `.9f` codec, and SVG exporters

# 9Fingers Studio (2026)

A 100% browser-native **continuous vector movie studio** inspired by Spaceballs’ iconic 1993 Amiga demo ***9 Fingers*** and Eric Chahi’s ***Another World***.

Turn any video or image into ultra-compressed, 60fps continuously morphing vector movies—with zero backend servers.

## What’s New in the 2026 Rebuild

- **100% Client-Side (Vite + TypeScript + WebGPU):** No Nuxt 2 / Koa / FFmpeg server needed.
- **In-Browser AI Rotoscoping:** `briaai/RMBG-1.4` and `Xenova/modnet` through `@huggingface/transformers`, on WebGPU or the CPU. **Luma Silhouette**, **Cel Bands** and **Background Difference Key** need no download.
- **Real continuity:** shapes keep their identity and their vertices from frame to frame, so in-betweens move instead of cross-fading. Each scene gets its own palette, and nothing morphs across a cut.
- **No cracks:** each colour is painted slightly under the ones above it, so neighbouring shapes never leave gaps and every visible edge is stored once.
- **Vector compression:** `.9f` files use the `9FV3` format, an adaptive range coder that stores only the vertices that moved, vanished or appeared. The studio still opens `9FV1` and `9FV2` files. Older players cannot open new ones.
- **Mediabunny WebCodecs Import & Offline Video Export:** Demuxes & decodes MP4, MOV, WebM, MKV, and MPEG-TS frame-accurately via `mediabunny` (`CanvasSink`), and exports crisp upscaled 30/60fps **MP4 (H.264/HEVC/AV1)**, **WebM (VP9/AV1, including transparent alpha)**, and **MOV** videos faster than realtime (`CanvasSource` + `BufferTarget`).
- **Multiple Vector Exports:**
  - `.9f` binary stream (drag & drop right back into the studio to play)
  - **Standalone 60fps Animated `.svg`** (the `.9f` data plus the studio's own player in one file; scripts only run when it is opened directly or through `<object>` or `<iframe>`)
  - **Pure SMIL `.svg`** (no JavaScript, so it also plays inside `<img>`; much larger)
  - Current-frame `.svg`

> The original 2019 Nuxt 2 / `primitive.js` / `potrace` prototype is preserved intact under [`legacy/`](./legacy/).

## Quick Start

```bash
npm install
npm run dev
```

Open the local Vite URL in Chrome or Edge (WebGPU-enabled for AI cutout mode). Any video/image placed in `./input/` (such as `input/test.mp4`) automatically appears as a one-click load button in the top bar during `npm run dev`.

## Choosing a look

Start with the default 24-colour trace. Changing a setting re-runs the trace in a background worker while the last result keeps playing. **Compare** lets you drag across the image. **Error map** highlights the largest RGB differences. Both compare exact keyframes and ignore curves, trails and other display effects. Space plays and pauses, and the arrow keys step one frame.

- **Faithful** uses 32 colours on a 640px grid. **Ultra** uses 48 colours at 1280px and sets the clip length to one second. The studio holds frames in memory and limits a run to 65 million input pixels.
- **Classic** uses 16 colours. **Floppy** uses eight colours, whole-pixel vertices and an 880 KiB target.
- **Target KiB** searches for the finest detail that fits, in up to six extra passes. The size readout flags missed targets. Zero turns it off.
- **Refinement** and **Detail Threshold** decide how much error a shape has to remove to be worth storing. **Temporal Stabilizer** decides how firmly shapes keep their colours when the picture barely changes.
- **Primitive** tests diagonal splits and mutated subdivisions against source pixels. WebGPU calculates colour sums when available, with a CPU fallback.
- **Illustration** rounds traced outlines and keeps corners sharp. **Layered** downloads a segmentation model and reserves ten colours for the subject and six for the background. The 9 Fingers presets isolate silhouettes.
- RMBG-1.4 handles any subject. MODNet is a smaller download but only finds people.

RGB RMSE measures reconstruction error on a 0–255 scale. Edges retained counts source neighbour pairs with summed RGB differences over 90 that cross a reconstructed colour boundary. Static pixels changed counts label changes where the summed source difference between frames is below 12. Compare settings on the same grid and clip.

## Scripts

- `npm run dev` — Start the Vite studio dev server
- `npm run build` — Type-check and build production bundle to `dist/`
- `npm test` — Run the unit tests for tracing, continuity, the `.9f` codec and the exporters
- `npm run bench` — Trace clips from `input/test.mp4` and report error, flicker, size and speed. Needs `ffmpeg`. The options are listed at the top of `scripts/bench.mjs`

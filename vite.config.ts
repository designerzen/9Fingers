import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/**
 * Exposes local ./input/ sample files at /local-input/* during `vite dev`
 * so the user can test with ./input/test.mp4 in one click without copying 32MB into public/.
 */
function localInputPlugin(): Plugin {
  const inputDir = path.resolve(import.meta.dirname, 'input');
  return {
    name: '9fingers-local-input',
    configureServer(server) {
      server.middlewares.use('/local-input', (req, res, next) => {
        const reqPath = decodeURIComponent((req.url || '/').split('?')[0]);
        if (reqPath === '/list.json') {
          const files = fs.existsSync(inputDir)
            ? fs.readdirSync(inputDir).filter((f) => /\.(mp4|webm|mov|mkv|ts|png|jpe?g|webp)$/i.test(f))
            : [];
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ files }));
          return;
        }
        const safeName = path.basename(reqPath);
        const fullPath = path.join(inputDir, safeName);
        if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
          next();
          return;
        }
        const stat = fs.statSync(fullPath);
        const ext = path.extname(safeName).toLowerCase();
        const mime =
          ext === '.mp4' ? 'video/mp4'
            : ext === '.webm' ? 'video/webm'
            : ext === '.mov' ? 'video/quicktime'
            : ext === '.mkv' ? 'video/x-matroska'
            : ext === '.ts' ? 'video/mp2t'
            : ext === '.png' ? 'image/png'
            : ext === '.webp' ? 'image/webp'
            : 'image/jpeg';

        const range = req.headers.range;
        if (range) {
          const [startStr, endStr] = range.replace(/bytes=/, '').split('-');
          const start = parseInt(startStr, 10);
          const end = endStr ? parseInt(endStr, 10) : stat.size - 1;
          res.writeHead(206, {
            'Content-Range': `bytes ${start}-${end}/${stat.size}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': end - start + 1,
            'Content-Type': mime,
          });
          fs.createReadStream(fullPath, { start, end }).pipe(res);
        } else {
          res.writeHead(200, {
            'Content-Length': stat.size,
            'Content-Type': mime,
            'Accept-Ranges': 'bytes',
          });
          fs.createReadStream(fullPath).pipe(res);
        }
      });
    },
  };
}

export default defineConfig({
  base: process.env.VITE_BASE || '/',
  plugins: [localInputPlugin()],
  optimizeDeps: {
    exclude: ['@huggingface/transformers'],
  },
  worker: {
    // Lets the worker load the AI runtime only when a cutout mode asks for it.
    format: 'es',
  },
  server: {
    port: 5173,
    headers: {
      // Enables SharedArrayBuffer for multi-threaded WASM fallback when WebGPU isn't used
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
    },
  },
});

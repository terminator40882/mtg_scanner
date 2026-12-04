import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';

// Versions-Hash der großen Assets (Modelle, ORT, OpenCV). Wird als ?v= an die
// URLs gehängt, damit der Service-Worker-Cache bei Änderungen neu lädt.
function assetVersion() {
  const h = createHash('sha256');
  for (const f of [
    'public/models/det.onnx',
    'public/models/rec.onnx',
    'public/models/det.fp16.onnx',
    'public/models/rec.fp16.onnx',
    'public/models/rec-dict.json',
    'public/vendor/ort/ort.min.mjs',
    'public/vendor/ort/ort-wasm-simd-threaded.jsep.wasm',
    'public/vendor/opencv/opencv.js',
    'public/workers/vision.worker.js',
  ]) {
    if (existsSync(f)) h.update(readFileSync(f));
  }
  return h.digest('hex').slice(0, 12);
}

const isolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

export default defineConfig(({ command, isPreview }) => ({
  base: process.env.BASE_PATH || (command === 'build' || isPreview ? '/mtg_scanner/' : '/'),
  define: {
    __ASSET_VERSION__: JSON.stringify(assetVersion()),
    __BUILD_DATE__: JSON.stringify(new Date().toISOString().slice(0, 10)),
  },
  server: { headers: isolationHeaders },
  preview: { headers: isolationHeaders },
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
  plugins: [
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.js',
      registerType: 'autoUpdate',
      injectRegister: false,
      injectManifest: {
        globPatterns: ['**/*.{js,css,html,png,svg,webmanifest}'],
        globIgnores: ['vendor/**', 'models/**'],
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
      },
      devOptions: { enabled: false },
      manifest: {
        name: 'MTG Scanner',
        short_name: 'MTG Scanner',
        description: 'Magic-Karten per Kamera scannen und als Moxfield-Liste kopieren',
        lang: 'de',
        start_url: '.',
        scope: '.',
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#0f1115',
        theme_color: '#0f1115',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
    }),
  ],
  test: { include: ['tests/**/*.test.js'] },
}));

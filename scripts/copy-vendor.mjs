// Kopiert ONNX Runtime Web (JSEP-Build: WebGPU + WebNN + WASM) und OpenCV.js
// nach public/vendor, damit sie selbst gehostet und offline gecacht werden.
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const NM = join(ROOT, 'node_modules');
const files = [
  ['onnxruntime-web/dist/ort.min.mjs', 'ort/ort.min.mjs'],
  ['onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.mjs', 'ort/ort-wasm-simd-threaded.jsep.mjs'],
  ['onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.wasm', 'ort/ort-wasm-simd-threaded.jsep.wasm'],
  ['@techstark/opencv-js/dist/opencv.js', 'opencv/opencv.js'],
];
for (const [from, to] of files) {
  const dst = join(ROOT, 'public', 'vendor', to);
  mkdirSync(dirname(dst), { recursive: true });
  copyFileSync(join(NM, from), dst);
  console.log('kopiert', to);
}

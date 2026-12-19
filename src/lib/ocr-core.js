// Reine Vor- und Nachverarbeitung für PP-OCR (Detektion + Erkennung), ohne
// Abhängigkeit von Browser-APIs, damit sie auch in Node getestet werden kann.
import { minAreaRect } from './geometry.js';

const DET_MEAN = [0.485, 0.456, 0.406];
const DET_STD = [0.229, 0.224, 0.225];
export const REC_HEIGHT = 48;
export const REC_BUCKETS = [160, 320, 480, 640, 800];

// RGBA (Uint8ClampedArray, w*h*4) -> NCHW Float32 in BGR-Reihenfolge (wie PaddleOCR mit cv2)
export function detInput(rgba, w, h, out = new Float32Array(3 * w * h)) {
  const plane = w * h;
  const s0 = 1 / (255 * DET_STD[0]), s1 = 1 / (255 * DET_STD[1]), s2 = 1 / (255 * DET_STD[2]);
  const m0 = DET_MEAN[0] / DET_STD[0], m1 = DET_MEAN[1] / DET_STD[1], m2 = DET_MEAN[2] / DET_STD[2];
  for (let i = 0, p = 0; i < plane; i++, p += 4) {
    out[i] = rgba[p + 2] * s0 - m0; // B
    out[plane + i] = rgba[p + 1] * s1 - m1; // G
    out[2 * plane + i] = rgba[p] * s2 - m2; // R
  }
  return out;
}

// Detektionsgröße: lange Seite auf `longSide`, beide Seiten Vielfache von 32
export function detSize(w, h, longSide) {
  const r = longSide / Math.max(w, h);
  const dw = Math.max(32, Math.round((w * r) / 32) * 32);
  const dh = Math.max(32, Math.round((h * r) / 32) * 32);
  return [dw, dh];
}

// DB-Nachverarbeitung: Wahrscheinlichkeitskarte -> gedrehte Rechtecke {cx,cy,w,h,angle,score}
export function dbPostprocess(prob, w, h, { thresh = 0.3, boxThresh = 0.6, unclipRatio = 1.5, minSize = 3, maxCandidates = 400 } = {}) {
  const labels = new Int32Array(w * h);
  const boxes = [];
  const stack = new Int32Array(w * h);
  let next = 0;
  for (let start = 0; start < w * h; start++) {
    if (labels[start] || prob[start] <= thresh) continue;
    next++;
    // Flood-Fill (8er-Nachbarschaft); pro Zeile min/max x merken
    let sp = 0;
    stack[sp++] = start;
    labels[start] = next;
    let count = 0;
    let sum = 0;
    const rowMin = new Map();
    const rowMax = new Map();
    while (sp) {
      const idx = stack[--sp];
      const y = (idx / w) | 0;
      const x = idx - y * w;
      count++;
      sum += prob[idx];
      const mn = rowMin.get(y);
      if (mn === undefined || x < mn) rowMin.set(y, x);
      const mx = rowMax.get(y);
      if (mx === undefined || x > mx) rowMax.set(y, x);
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= w || (!dx && !dy)) continue;
          const n = ny * w + nx;
          if (!labels[n] && prob[n] > thresh) {
            labels[n] = next;
            stack[sp++] = n;
          }
        }
      }
    }
    if (count < 6) continue;
    const score = sum / count;
    if (score < boxThresh) continue;
    const pts = [];
    for (const [y, x0] of rowMin) {
      const x1 = rowMax.get(y);
      pts.push([x0, y], [x1 + 1, y], [x0, y + 1], [x1 + 1, y + 1]);
    }
    const r = minAreaRect(pts);
    if (Math.min(r.w, r.h) < minSize) continue;
    // "Unclip": Box um d = Fläche * ratio / Umfang erweitern
    const d = (r.w * r.h * unclipRatio) / (2 * (r.w + r.h));
    r.w += 2 * d;
    r.h += 2 * d;
    if (Math.min(r.w, r.h) < minSize + 2) continue;
    r.score = score;
    boxes.push(r);
    if (boxes.length >= maxCandidates) break;
  }
  return boxes;
}

// Ausschnitt eines gedrehten Rechtecks (Koordinaten im Quellbild) auf Höhe 48
// entzerren. src: {data: RGBA, width, height}. flip=true dreht um 180°.
// Rückgabe: {data: Float32Array(3*48*W) CHW/BGR normalisiert, width: W}
export function cropRect(src, rect, { flip = false, maxWidth = REC_BUCKETS[REC_BUCKETS.length - 1], padX = 0.0, padY = 0.0, plane = null } = {}) {
  const ratio = plane?.ratio ?? rect.w / Math.max(rect.h, 1);
  const outW = Math.max(16, Math.min(maxWidth, Math.round(REC_HEIGHT * ratio)));
  const H = REC_HEIGHT;
  const out = new Float32Array(3 * H * outW);
  let ux = Math.cos(rect.angle), uy = Math.sin(rect.angle);
  if (flip) {
    ux = -ux;
    uy = -uy;
  }
  const vx = -uy, vy = ux;
  const w = rect.w * (1 + padX), h = rect.h * (1 + padY);
  const ox = rect.cx - (ux * w) / 2 - (vx * h) / 2;
  const oy = rect.cy - (uy * w) / 2 - (vy * h) / 2;
  const { data, width: sw, height: sh } = src;
  const channelSize = H * outW;
  const sx = w / outW, sy = h / H;
  for (let j = 0; j < H; j++) {
    const fv = (j + 0.5) * sy;
    for (let i = 0; i < outW; i++) {
      const fu = (i + 0.5) * sx;
      let x = ox + ux * fu + vx * fv - 0.5;
      let y = oy + uy * fu + vy * fv - 0.5;
      if (plane) {
        [x, y] = plane.project(x + 0.5, y + 0.5);
        x -= 0.5;
        y -= 0.5;
      }
      if (x < 0) x = 0;
      if (y < 0) y = 0;
      if (x > sw - 1) x = sw - 1;
      if (y > sh - 1) y = sh - 1;
      const x0 = x | 0, y0 = y | 0;
      const x1 = Math.min(x0 + 1, sw - 1), y1 = Math.min(y0 + 1, sh - 1);
      const ax = x - x0, ay = y - y0;
      const p00 = (y0 * sw + x0) * 4, p10 = (y0 * sw + x1) * 4, p01 = (y1 * sw + x0) * 4, p11 = (y1 * sw + x1) * 4;
      const o = j * outW + i;
      for (let c = 0; c < 3; c++) {
        const v =
          (data[p00 + c] * (1 - ax) + data[p10 + c] * ax) * (1 - ay) +
          (data[p01 + c] * (1 - ax) + data[p11 + c] * ax) * ay;
        // BGR: Kanal 0 = Blau
        out[(2 - c) * channelSize + o] = v / 127.5 - 1;
      }
    }
  }
  return { data: out, width: outW };
}

export function bucketFor(width) {
  for (const b of REC_BUCKETS) if (width <= b) return b;
  return REC_BUCKETS[REC_BUCKETS.length - 1];
}

// Mehrere Ausschnitte zu einem Batch [N,3,48,bucket] zusammenfassen (rechts mit 0 gepolstert)
export function recBatch(crops, bucket) {
  const H = REC_HEIGHT;
  const out = new Float32Array(crops.length * 3 * H * bucket);
  crops.forEach((crop, n) => {
    const w = Math.min(crop.width, bucket);
    for (let c = 0; c < 3; c++)
      for (let y = 0; y < H; y++) {
        const srcOff = c * H * crop.width + y * crop.width;
        const dstOff = ((n * 3 + c) * H + y) * bucket;
        out.set(crop.data.subarray(srcOff, srcOff + w), dstOff);
      }
  });
  return out;
}

// CTC-Greedy-Dekodierung. probs: [N,T,C]; dict: Zeichen ohne Blank; letzter Index = Leerzeichen
export function ctcDecode(probs, n, t, c, dict) {
  const results = [];
  for (let b = 0; b < n; b++) {
    let text = '';
    let confSum = 0;
    let confN = 0;
    let prev = -1;
    for (let k = 0; k < t; k++) {
      const off = (b * t + k) * c;
      let best = 0;
      let bestP = probs[off];
      for (let j = 1; j < c; j++) {
        const p = probs[off + j];
        if (p > bestP) {
          bestP = p;
          best = j;
        }
      }
      if (best !== 0 && best !== prev) {
        text += best - 1 < dict.length ? dict[best - 1] : ' ';
        confSum += bestP;
        confN++;
      }
      prev = best;
    }
    results.push({ text: text.trim(), conf: confN ? confSum / confN : 0 });
  }
  return results;
}

// Minimaler Parser für die character_dict-Liste aus PaddleOCRs inference.yml
export function parseCharacterDict(yml) {
  const lines = yml.split(/\r?\n/);
  const start = lines.findIndex((l) => /^\s*character_dict:\s*$/.test(l));
  if (start < 0) throw new Error('character_dict nicht gefunden');
  const out = [];
  for (let i = start + 1; i < lines.length; i++) {
    const m = /^\s*- (.*)$/.exec(lines[i]);
    if (!m) break;
    let v = m[1];
    if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) v = v.slice(1, -1).replace(/''/g, "'");
    else if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) v = JSON.parse(v);
    out.push(v);
  }
  return out;
}

import { titleCrop } from '../lib/card-plane.js';
// OCR-Worker: PP-OCRv5 (Detektion + Erkennung) über ONNX Runtime Web.
// Backend-Reihenfolge (automatisch): WebNN (NPU) → WebGPU FP16 → WebGPU → WASM (alle Kerne).
import { detInput, detSize, dbPostprocess, cropRect, bucketFor, recBatch, ctcDecode, REC_HEIGHT } from '../lib/ocr-core.js';
import { selectTitleCandidates, typeLineBelow, sameLineBoxesBefore, predecessorKind, typeLineFragments } from '../lib/titles.js';
import { TypeLineFilter, typeLineRead } from '../lib/typeline.js';
import { CardMatcher, isKeywordLine, isKeywordCost, similarity, normalize } from '../lib/matcher.js';
import { judgeTitles, plausibleRead } from '../lib/titlecheck.js';

let ort = null;
let det = null; // {session, fixed: bool}
let rec = null; // {sessions: Map(key -> session), fixed: bool, create(bucket)}
let dict = null;
let matcher = null;
let typeFilter = null;
let risky = new Set(); // Namen, die einen Lage-Nachweis brauchen (cards.json: risky)
let backend = null;
let probeText = '';
let base = './';
let version = '';

const BACKENDS = ['webnn', 'webgpu-fp16', 'webgpu', 'wasm'];
const WEBNN_REC_BATCH = 8;

function post(msg, transfer) {
  self.postMessage(msg, transfer || []);
}

async function hasShaderF16() {
  if (!('gpu' in navigator)) return false;
  try {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    return !!adapter && adapter.features.has('shader-f16');
  } catch {
    return false;
  }
}

async function backendAvailable(name) {
  if (name === 'wasm') return true;
  if (name === 'webnn') return 'ml' in navigator;
  if (!('gpu' in navigator)) return false;
  try {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return false;
    if (name === 'webgpu-fp16') return adapter.features.has('shader-f16');
    return true;
  } catch {
    return false;
  }
}

function providersFor(name) {
  if (name === 'webnn') return [{ name: 'webnn', deviceType: 'npu' }];
  if (name.startsWith('webgpu')) return ['webgpu'];
  return ['wasm'];
}

async function fetchModel(file) {
  const res = await fetch(`${base}models/${file}?v=${version}`);
  if (!res.ok) throw new Error(`Modell ${file} nicht ladbar (${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

async function createSessions(name, detShape) {
  const fp16 = name === 'webgpu-fp16' || name === 'webnn';
  const [detBytes, recBytes] = await Promise.all([
    fetchModel(fp16 ? 'det.fp16.onnx' : 'det.onnx'),
    fetchModel(fp16 ? 'rec.fp16.onnx' : 'rec.onnx'),
  ]);
  const opts = { executionProviders: providersFor(name), graphOptimizationLevel: 'all', logSeverityLevel: 3 };
  if (name === 'webnn') {
    // WebNN braucht feste Eingabegrößen
    const detSession = await ort.InferenceSession.create(detBytes, {
      ...opts,
      freeDimensionOverrides: { 'DynamicDimension.0': 1, 'DynamicDimension.1': detShape[1], 'DynamicDimension.2': detShape[0] },
    });
    const recSessions = new Map();
    const recCreate = async (bucket) => {
      if (!recSessions.has(bucket))
        recSessions.set(
          bucket,
          await ort.InferenceSession.create(recBytes, {
            ...opts,
            freeDimensionOverrides: { 'DynamicDimension.0': WEBNN_REC_BATCH, 'DynamicDimension.1': bucket },
          }),
        );
      return recSessions.get(bucket);
    };
    await recCreate(320);
    return { det: { session: detSession, fixed: detShape }, rec: { get: recCreate, fixed: true } };
  }
  const detSession = await ort.InferenceSession.create(detBytes, opts);
  const recSession = await ort.InferenceSession.create(recBytes, opts);
  return { det: { session: detSession, fixed: null }, rec: { get: async () => recSession, fixed: false } };
}

async function runDet(input, dw, dh) {
  const t = new ort.Tensor('float32', input, [1, 3, dh, dw]);
  const out = await det.session.run({ x: t });
  const o = out[det.session.outputNames[0]];
  const data = o.data;
  t.dispose?.();
  return data;
}

async function runRec(crops) {
  // nach Breiten-Bucket gruppieren und in Batches auswerten
  const results = new Array(crops.length);
  const groups = new Map();
  crops.forEach((c, i) => {
    const b = bucketFor(c.width);
    if (!groups.has(b)) groups.set(b, []);
    groups.get(b).push(i);
  });
  for (const [bucket, idx] of groups) {
    const session = await rec.get(bucket);
    const batchSize = rec.fixed ? WEBNN_REC_BATCH : idx.length;
    for (let s = 0; s < idx.length; s += batchSize) {
      const part = idx.slice(s, s + batchSize);
      const batch = part.map((i) => crops[i]);
      while (rec.fixed && batch.length < WEBNN_REC_BATCH) batch.push(batch[0]);
      const t = new ort.Tensor('float32', recBatch(batch, bucket), [batch.length, 3, REC_HEIGHT, bucket]);
      const out = await session.run({ x: t });
      const o = out[session.outputNames[0]];
      const [n, tt, c] = o.dims;
      const dec = ctcDecode(o.data, n, tt, c, dict);
      part.forEach((i, k) => (results[i] = dec[k]));
      t.dispose?.();
    }
  }
  return results;
}

// Testbild mit bekanntem Text: prüft, ob ein Backend korrekt rechnet
function probeCrop() {
  const W = 460, H = 72;
  const c = new OffscreenCanvas(W, H);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#efe6d8';
  g.fillRect(0, 0, W, H);
  g.fillStyle = '#111';
  g.font = 'bold 36px sans-serif';
  g.textBaseline = 'middle';
  g.fillText('Lightning Bolt', 20, H / 2 + 2);
  const tw = g.measureText('Lightning Bolt').width;
  const img = g.getImageData(0, 0, W, H);
  // eng zuschneiden wie eine Detektionsbox (viel Leerraum verwirrt das Modell)
  return cropRect(img, { cx: 20 + tw / 2, cy: H / 2 + 2, w: tw + 16, h: 54, angle: 0 });
}

async function initBackend(pref, detShape) {
  const order = pref && pref !== 'auto' ? [pref, ...BACKENDS.filter((b) => b !== pref && BACKENDS.indexOf(b) > BACKENDS.indexOf(pref))] : BACKENDS;
  const errors = [];
  for (const name of order) {
    if (!(await backendAvailable(name))) {
      errors.push(`${name}: nicht verfügbar`);
      continue;
    }
    try {
      post({ type: 'status', text: `Starte ${name} …` });
      const s = await createSessions(name, detShape);
      det = s.det;
      rec = s.rec;
      // Probe + Aufwärmen (Shader kompilieren)
      const [r] = await runRec([probeCrop()]);
      const sim = similarity(normalize(r.text), 'lightning bolt');
      // Kaputte Backends liefern Unsinn (Ähnlichkeit ~0); kleine Lesefehler sind ok
      if (sim < 0.5) throw new Error(`Probe falsch erkannt: "${r.text}"`);
      probeText = r.text;
      const [dw, dh] = detShape;
      await runDet(new Float32Array(3 * dw * dh), dw, dh);
      backend = name;
      return { backend: name, errors };
    } catch (e) {
      errors.push(`${name}: ${e.message || e}`);
      det = rec = null;
    }
  }
  throw new Error('Kein OCR-Backend funktioniert:\n' + errors.join('\n'));
}

async function init(msg) {
  base = new URL(msg.base, self.location.href).href;
  version = msg.version || '';
  const t0 = performance.now();
  ort = await import(/* @vite-ignore */ `${base}vendor/ort/ort.min.mjs?v=${version}`);
  ort.env.wasm.wasmPaths = {
    wasm: `${base}vendor/ort/ort-wasm-simd-threaded.jsep.wasm?v=${version}`,
    mjs: `${base}vendor/ort/ort-wasm-simd-threaded.jsep.mjs?v=${version}`,
  };
  ort.env.wasm.proxy = false;
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(navigator.hardwareConcurrency || 4, 8) : 1;
  ort.env.logLevel = 'error';
  const [dictRes, cardsRes] = await Promise.all([fetch(`${base}models/rec-dict.json?v=${version}`), fetch(msg.cardsUrl)]);
  dict = await dictRes.json();
  const cards = await cardsRes.json();
  matcher = new CardMatcher(cards.cards);
  typeFilter = new TypeLineFilter(cards.typeWords);
  risky = new Set((cards.risky || []).map(normalize));
  const info = await initBackend(msg.backend, msg.detShape);
  post({
    type: 'ready',
    backend: info.backend,
    errors: info.errors,
    threads: ort.env.wasm.numThreads,
    isolated: self.crossOriginIsolated,
    f16: await hasShaderF16(),
    probe: probeText,
    ms: Math.round(performance.now() - t0),
  });
}

// Ausschnitt um ein gedrehtes Rechteck aus dem Vollbild lesen (nur diesen Bereich)
function readRegion(bitmap, rect, maxTextHeight = 64) {
  const corners = [
    [-1, -1], [1, -1], [1, 1], [-1, 1],
  ].map(([a, b]) => {
    const ux = Math.cos(rect.angle), uy = Math.sin(rect.angle);
    return [rect.cx + (a * rect.w * ux) / 2 - (b * rect.h * uy) / 2, rect.cy + (a * rect.w * uy) / 2 + (b * rect.h * ux) / 2];
  });
  const pad = 2;
  const x0 = Math.max(0, Math.floor(Math.min(...corners.map((c) => c[0]))) - pad);
  const y0 = Math.max(0, Math.floor(Math.min(...corners.map((c) => c[1]))) - pad);
  const x1 = Math.min(bitmap.width, Math.ceil(Math.max(...corners.map((c) => c[0]))) + pad);
  const y1 = Math.min(bitmap.height, Math.ceil(Math.max(...corners.map((c) => c[1]))) + pad);
  const sw = Math.max(1, x1 - x0), sh = Math.max(1, y1 - y0);
  const scale = Math.min(1, maxTextHeight / Math.max(rect.h, 1));
  const dw = Math.max(1, Math.round(sw * scale)), dh = Math.max(1, Math.round(sh * scale));
  const c = new OffscreenCanvas(dw, dh);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.drawImage(bitmap, x0, y0, sw, sh, 0, 0, dw, dh);
  const img = g.getImageData(0, 0, dw, dh);
  const local = { cx: (rect.cx - x0) * scale, cy: (rect.cy - y0) * scale, w: rect.w * scale, h: rect.h * scale, angle: rect.angle };
  return { img, local };
}

let detCanvas = null;
async function processFrame(msg) {
  const { bitmap, id } = msg;
  const t0 = performance.now();
  const roi = msg.roi || [0, 0, bitmap.width, bitmap.height];
  const [dw, dh] = det.fixed || detSize(roi[2], roi[3], msg.longSide || 1280);
  if (!detCanvas || detCanvas.width !== dw || detCanvas.height !== dh) detCanvas = new OffscreenCanvas(dw, dh);
  const g = detCanvas.getContext('2d', { willReadFrequently: true });
  g.drawImage(bitmap, roi[0], roi[1], roi[2], roi[3], 0, 0, dw, dh);
  const img = g.getImageData(0, 0, dw, dh);
  const t1 = performance.now();
  const prob = await runDet(detInput(img.data, dw, dh), dw, dh);
  const t2 = performance.now();
  const sx = roi[2] / dw, sy = roi[3] / dh;
  const boxes = dbPostprocess(prob, dw, dh).map((b) => ({
    // Achtung: bei ungleichmäßiger Skalierung ist das eine Näherung (Seitenverhältnis bleibt fast gleich)
    cx: roi[0] + b.cx * sx,
    cy: roi[1] + b.cy * sy,
    w: b.w * Math.hypot(Math.cos(b.angle) * sx, Math.sin(b.angle) * sy),
    h: b.h * Math.hypot(Math.sin(b.angle) * sx, Math.cos(b.angle) * sy),
    angle: Math.atan2(Math.sin(b.angle) * sy, Math.cos(b.angle) * sx),
    score: b.score,
  }));
  const cand = selectTitleCandidates(boxes, { max: msg.maxCandidates || 40, skip: msg.skip || [] });
  const regions = cand.map((i) => readRegion(bitmap, boxes[i]));
  const t3 = performance.now();

  // Durchgang 1: normale Leserichtung
  const reads1 = await runRec(regions.map((r) => cropRect(r.img, r.local)));
  // Typzeilen ("Creature — Goblin") sind keine Namen; merken, ob es ein Token ist
  const typeLines = new Map(); // k -> {token}
  const evalRead = (r, k) => {
    if (!r || r.conf < 0.6) return null;
    // Schlüsselwort-Zeile ("Flying"), außer sie ist selbst ein Kartenname
    // ("Flash"; der braucht dann den Lage-Nachweis); "Flashback {R}", "Equip 2"
    if ((isKeywordLine(r.text) && !matcher.isExact(r.text)) || isKeywordCost(r.text)) return null;
    const tl = typeLineRead(typeFilter, matcher, r.text);
    if (tl) {
      const prev = typeLines.get(k);
      typeLines.set(k, { token: tl.token || !!prev?.token, conf: Math.max(r.conf, prev?.conf || 0) });
      return null;
    }
    const m = matcher.match(r.text);
    return m && m.accepted && plausibleRead(r.text, m.alias) ? m : null;
  };
  // Lesung der Box vor einer Erkennung: Typzeile, Kartenname oder nichts davon
  const readKind = (r) => {
    if (!r || r.conf < 0.5) return 'other';
    if (typeFilter.classify(r.text) || typeLineRead(typeFilter, matcher, r.text)) return 'type';
    return matcher.match(r.text)?.accepted ? 'name' : 'other';
  };
  const m1 = reads1.map((r, k) => evalRead(r, k));
  // Only retry an uncertain stack title. A disagreement between accepted
  // names must not be resolved by selecting the higher OCR confidence.
  const conflicts = new Set();
  let retries = 0;
  if (msg.quad) {
    const retry = [];
    cand.forEach((bi, k) => {
      if (typeLines.has(k) || (m1[k]?.score >= 0.95 && reads1[k].conf >= 0.85)) return;
      const plane = titleCrop(msg.quad, boxes[bi], regions[k]);
      if (plane) retry.push({ k, crop: cropRect(regions[k].img, plane.rect, { plane }) });
    });
    retries = retry.length;
    if (retry.length) {
      const reads = await runRec(retry.map(r => r.crop));
      retry.forEach(({ k }, i) => {
        const match = evalRead(reads[i], k);
        if (!match) return;
        if (m1[k] && m1[k].name !== match.name) conflicts.add(k);
        else if (!m1[k] || reads[i].conf > reads1[k].conf) {
          m1[k] = match;
          reads1[k] = reads[i];
        }
      });
    }
  }
  // Durchgang 2: um 180° gedreht, nur wo nötig (sicher gelesene Typzeilen nicht)
  const need = cand.map((_, k) => k).filter((k) => (!m1[k] || reads1[k].conf < 0.85) && !(typeLines.get(k)?.conf >= 0.85));
  const reads2 = need.length ? await runRec(need.map((k) => cropRect(regions[k].img, regions[k].local, { flip: true }))) : [];
  const t4 = performance.now();

  const items = [];
  const candKind = []; // k -> 'type' | 'name' | 'other' (für die Typzeilen-Stücke)
  cand.forEach((bi, k) => {
    if (typeLines.has(k) || conflicts.has(k)) return;
    let best = m1[k] ? { m: m1[k], r: reads1[k], flipped: false } : null;
    const j = need.indexOf(k);
    if (j >= 0) {
      const m2 = evalRead(reads2[j], k);
      if (m2 && (!best || reads2[j].conf > best.r.conf)) best = { m: m2, r: reads2[j], flipped: true };
    }
    candKind[k] = best ? 'name' : 'other';
    // Lesung in normaler Richtung: zum Zusammensetzen zerteilter Titel
    const text = reads1[k] && reads1[k].conf >= 0.6 ? reads1[k].text : null;
    items.push({ bi, m: best?.m || null, r: best?.r || reads1[k], flipped: !!best?.flipped, text });
  });
  for (const k of typeLines.keys()) candKind[k] = 'type';
  // Zerteilte Titel zusammensetzen, Zeilenteile verwerfen, Lage-Nachweis anhängen
  const typeLineIdx = new Set([...typeLines.keys()].map((k) => cand[k]));
  const skip = msg.skip || [];
  const known = skip.length ? boxes.flatMap((b, i) => (skip.some((s) => Math.hypot(s.cx - b.cx, s.cy - b.cy) < s.r) ? [i] : [])) : [];
  let detections = judgeTitles(boxes, items, { matcher, risky, typeLineIdx, known });
  // Typzeilen werden gern geteilt: am Gedankenstrich ("Basic Land" | "— Island")
  // oder an einem Manasymbol (Full-Art-Länder). Das hintere Stück ist dann ein
  // exakter Kartenname und stünde als zweite Karte in der Liste. Deshalb die
  // Boxen davor auf derselben Zeile ansehen (und lesen, falls sie noch keine
  // Kandidaten waren).
  const typeIdx = new Set([...typeLines.keys()].map((k) => cand[k]));
  let fragments = 0;
  let extraReads = 0;
  if (detections.length) {
    const candOf = new Map(cand.map((bi, k) => [bi, k]));
    // bis zu drei Boxen davor (nächste zuerst), nur bei Namen, die das Ende
    // einer Typzeile sein können (sonst kostet das Lesen nur Zeit)
    const before = detections.map((d) => (typeFilter.isSubtypeName(d.name) ? sameLineBoxesBefore(boxes, d.rect).slice(0, 3) : []));
    const kindOf = new Map(); // Box -> 'type' | 'name' | 'other'
    for (const list of before) for (const j of list) if (candOf.has(j)) kindOf.set(j, candKind[candOf.get(j)]);
    const extra = [];
    const flip = new Map();
    before.forEach((list, i) => {
      for (const j of list)
        if (!kindOf.has(j) && !flip.has(j) && extra.length < 8) {
          extra.push(j);
          flip.set(j, detections[i].flipped); // in der Leserichtung der Erkennung lesen
        }
    });
    if (extra.length) {
      const regs = extra.map((j) => readRegion(bitmap, boxes[j]));
      const reads = await runRec(regs.map((r, n) => cropRect(r.img, r.local, { flip: flip.get(extra[n]) })));
      extraReads = reads.length;
      extra.forEach((j, n) => {
        const kd = readKind(reads[n]);
        kindOf.set(j, kd);
        if (kd === 'type') typeIdx.add(j);
      });
    }
    const kinds = before.map((list) => predecessorKind(list.filter((j) => kindOf.has(j)).map((j) => kindOf.get(j))));
    const drop = typeLineFragments(detections.map((d, i) => ({ name: d.name, rect: d.rect, pred: kinds[i] })));
    if (drop.size) {
      fragments = drop.size;
      detections.forEach((d, i) => drop.has(i) && typeIdx.add(d.box));
      detections = detections.filter((_, i) => !drop.has(i));
    }
  }
  // Tokens ignorieren: Titel, unter dem auf derselben Karte eine Token-Typzeile
  // steht ("Token Creature — Goblin"), wird verworfen
  const tokenLines = [...typeLines].filter(([, v]) => v.token).map(([k]) => boxes[cand[k]]);
  const tokens = [];
  if (tokenLines.length) {
    detections = detections.filter((d) => {
      const isToken = tokenLines.some((line) => typeLineBelow(d.rect, line));
      if (isToken) tokens.push(d.name);
      return !isToken;
    });
  }
  for (const d of detections) delete d.box;
  bitmap.close?.();
  post({
    type: 'result',
    id,
    t: msg.t,
    detections,
    lines: boxes.length,
    // alle Textzeilen (Mitte, Höhe): Wo eine bekannte Karte liegen müsste, aber
    // keine Zeile ist, liegt sie nicht (mehr) – Hinweis auf Drift
    lineBoxes: boxes.map((b) => [Math.round(b.cx), Math.round(b.cy), Math.round(b.h * 10) / 10]),
    tokens,
    fragments,
    debugLines: msg.debug ? boxes.map((b, i) => ({ cx: b.cx, cy: b.cy, w: b.w, h: b.h, angle: b.angle, kind: typeIdx.has(i) ? 'type' : null })) : null,
    debugReads: msg.debug ? cand.map((bi, k) => ({ i: bi, text: reads1[k]?.text, conf: reads1[k]?.conf, flipped: need.includes(k) ? reads2[need.indexOf(k)]?.text : undefined })) : null,
    candidates: cand.length,
    timings: { prep: t1 - t0, det: t2 - t1, post: t3 - t2, rec: t4 - t3, total: performance.now() - t0, recCount: retries + cand.length + need.length + extraReads },
    detShape: [dw, dh],
  });
}

self.onmessage = async (e) => {
  const msg = e.data;
  try {
    if (msg.type === 'init') await init(msg);
    else if (msg.type === 'frame') await processFrame(msg);
  } catch (err) {
    msg.bitmap?.close?.();
    post({ type: 'error', id: msg.id, phase: msg.type, message: String(err?.message || err) });
  }
};

/* Vision-Worker (klassischer Worker, lädt OpenCV.js):
 * - Kamerabewegung zwischen aufeinanderfolgenden Frames (ORB + RANSAC-Homographie)
 * - Bildschärfe (Varianz des Laplace-Operators)
 * - Kartenumrisse (Vierecke mit Seitenverhältnis ~63:88)
 * - Bildänderung im Mittelbereich (für den Stapel-Modus)
 */
/* global cv */
let ready = false;
let orb = null;
let matcher = null;
// Referenz-Frame fürs Tracking. Bei einem misslungenen Frame (z.B. Unschärfe)
// bleibt die Referenz erhalten, damit der nächste Frame wieder anknüpfen kann.
let ref = null; // {id, kp: KeyPointVector, desc: Mat}
let prevGray = null; // letzter Frame (für Bewegungsmaß)
let prevId = null;
let failCount = 0;
const MAX_FAILS = 3;
// Ausbreiten-Modus auf einfarbigem Untergrund (Filz, Tischdecke):
// - wenig Punkte -> FAST-Schwelle fürs nächste Bild senken (findet feine
//   Struktur), dafür strengere Annahme der Bewegung
// - "leere" Bilder (kaum Ecken bei normaler Schwelle, auch starke Unschärfe)
//   werden nie Referenz, außer sie passen zur alten; das nächste Bild mit
//   Struktur knüpft an die alte Referenz an (Kamera zurück an derselben
//   Stelle) oder beginnt sofort neu (neue Stelle)
const FAST_STEPS = [20, 12, 7];
let fastIdx = 0;
const MIN_FEATURES = 40;
let lostStreak = 0;
let fast20 = null; // Ecken bei normaler Schwelle zählen, während sie gesenkt ist
let canvas = null;

function post(msg) {
  self.postMessage(msg);
}

async function init(base, version) {
  self.Module = undefined;
  importScripts(base + 'vendor/opencv/opencv.js?v=' + version);
  if (self.cv instanceof Promise) self.cv = await self.cv;
  else if (!self.cv.Mat) await new Promise((r) => (self.cv.onRuntimeInitialized = r));
  orb = new cv.ORB(700);
  fast20 = new cv.FastFeatureDetector();
  fast20.setThreshold(FAST_STEPS[0]);
  matcher = new cv.BFMatcher(cv.NORM_HAMMING, false);
  ready = true;
  post({ type: 'ready' });
}

function resetRef() {
  if (ref) {
    ref.kp.delete();
    ref.desc.delete();
    ref = null;
  }
  failCount = 0;
  lostStreak = 0;
}

// Ecken bei normaler Schwelle (Rauschen auf glatter Fläche zählt nicht)
function cornerCount(gray, features, strict) {
  if (!strict) return features;
  const k = new cv.KeyPointVector();
  fast20.detect(gray, k);
  const n = k.size();
  k.delete();
  return n;
}

// FAST-Schwelle an die Punktzahl anpassen (nur im Ausbreiten-Modus)
function adaptThreshold(features, adaptive) {
  const before = fastIdx;
  if (!adaptive) fastIdx = 0;
  else if (features < 150 && fastIdx < FAST_STEPS.length - 1) fastIdx++;
  else if (features > 500 && fastIdx > 0) fastIdx--;
  if (fastIdx !== before) orb.setFastThreshold(FAST_STEPS[fastIdx]);
}

function sharpness(gray) {
  const lap = new cv.Mat();
  cv.Laplacian(gray, lap, cv.CV_64F);
  const mean = new cv.Mat(), std = new cv.Mat();
  cv.meanStdDev(lap, mean, std);
  const v = std.data64F[0] ** 2;
  lap.delete(); mean.delete(); std.delete();
  return v;
}

function centerMotion(gray) {
  if (!prevGray || prevGray.cols !== gray.cols || prevGray.rows !== gray.rows) return 0;
  const w = gray.cols, h = gray.rows;
  const r = new cv.Rect(Math.round(w * 0.3), Math.round(h * 0.2), Math.round(w * 0.4), Math.round(h * 0.6));
  const a = gray.roi(r), b = prevGray.roi(r);
  const d = new cv.Mat();
  cv.absdiff(a, b, d);
  const m = cv.mean(d)[0];
  a.delete(); b.delete(); d.delete();
  return m;
}

// Bildänderung in der Mitte NACH Herausrechnen der Kamerabewegung:
// Handwackeln -> klein, Karte wird weggezogen -> groß
function residualMotion(gray, H) {
  if (!prevGray || prevGray.cols !== gray.cols || prevGray.rows !== gray.rows) return 0;
  const warped = new cv.Mat();
  const Hm = cv.matFromArray(3, 3, cv.CV_64F, H);
  cv.warpPerspective(prevGray, warped, Hm, new cv.Size(gray.cols, gray.rows), cv.INTER_LINEAR, cv.BORDER_REPLICATE);
  const w = gray.cols, h = gray.rows;
  const r = new cv.Rect(Math.round(w * 0.2), Math.round(h * 0.15), Math.round(w * 0.6), Math.round(h * 0.7));
  const a = gray.roi(r), b = warped.roi(r);
  const ba = new cv.Mat(), bb = new cv.Mat(), d = new cv.Mat();
  // leicht weichzeichnen, damit Rauschen/Subpixel-Fehler nicht zählen
  cv.GaussianBlur(a, ba, new cv.Size(5, 5), 0);
  cv.GaussianBlur(b, bb, new cv.Size(5, 5), 0);
  cv.absdiff(ba, bb, d);
  const m = cv.mean(d)[0];
  [warped, Hm, a, b, ba, bb, d].forEach((x) => x.delete());
  return m;
}

function findQuads(gray) {
  const quads = [];
  const blur = new cv.Mat(), edges = new cv.Mat(), contours = new cv.MatVector(), hier = new cv.Mat();
  cv.GaussianBlur(gray, blur, new cv.Size(5, 5), 0);
  cv.Canny(blur, edges, 40, 120);
  const k = cv.Mat.ones(3, 3, cv.CV_8U);
  cv.dilate(edges, edges, k);
  cv.findContours(edges, contours, hier, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
  const minArea = gray.cols * gray.rows * 0.01;
  for (let i = 0; i < contours.size(); i++) {
    const c = contours.get(i);
    const area = cv.contourArea(c);
    if (area < minArea) { c.delete(); continue; }
    const approx = new cv.Mat();
    cv.approxPolyDP(c, approx, 0.03 * cv.arcLength(c, true), true);
    if (approx.rows === 4 && cv.isContourConvex(approx)) {
      const p = [];
      for (let j = 0; j < 4; j++) p.push([approx.data32S[j * 2], approx.data32S[j * 2 + 1]]);
      const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
      const s1 = (d(p[0], p[1]) + d(p[2], p[3])) / 2, s2 = (d(p[1], p[2]) + d(p[3], p[0])) / 2;
      const ratio = Math.min(s1, s2) / Math.max(s1, s2);
      if (ratio > 0.6 && ratio < 0.85) quads.push({ pts: p, area });
    }
    approx.delete(); c.delete();
  }
  blur.delete(); edges.delete(); contours.delete(); hier.delete(); k.delete();
  // doppelte (innere/äußere Kante) entfernen
  quads.sort((a, b) => b.area - a.area);
  const out = [];
  for (const q of quads) {
    const cx = q.pts.reduce((s, p) => s + p[0], 0) / 4, cy = q.pts.reduce((s, p) => s + p[1], 0) / 4;
    if (out.some((o) => Math.hypot(o.cx - cx, o.cy - cy) < Math.sqrt(o.area) * 0.25)) continue;
    out.push({ ...q, cx, cy });
  }
  return out.slice(0, 30).map((q) => q.pts);
}

function track(msg) {
  const { bitmap, id } = msg;
  const w = bitmap.width, h = bitmap.height;
  if (!canvas || canvas.width !== w || canvas.height !== h) canvas = new OffscreenCanvas(w, h);
  const g = canvas.getContext('2d', { willReadFrequently: true });
  g.drawImage(bitmap, 0, 0);
  bitmap.close();
  const img = g.getImageData(0, 0, w, h);
  const rgba = cv.matFromImageData(img);
  const gray = new cv.Mat();
  cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
  rgba.delete();

  const sharp = sharpness(gray);
  const motion = centerMotion(gray);
  const kp = new cv.KeyPointVector();
  const desc = new cv.Mat();
  const noMask = new cv.Mat();
  const threshold = FAST_STEPS[fastIdx];
  orb.detectAndCompute(gray, noMask, kp, desc);
  noMask.delete();
  const features = kp.size();
  adaptThreshold(features, !!msg.adaptive);
  // Mit gesenkter Schwelle sind mehr Zufallspunkte dabei: strenger annehmen
  const strict = threshold < FAST_STEPS[0];
  const empty = !!msg.adaptive && cornerCount(gray, features, strict) < MIN_FEATURES;
  if (msg.reset) resetRef();

  const flow = [];
  const guide = msg.guide;
  let art = null;
  if (guide) {
    art = new Uint8Array(256);
    for (let i = 0; i < art.length; i++) {
      const x = Math.floor(guide.x + guide.w * (0.12 + (i % 16) * 0.05));
      const y = Math.floor(guide.y + guide.h * (0.16 + (i >> 4) * 0.022));
      art[i] = gray.data[y * w + x];
    }
  }
  let H = null, inliers = 0, matches = 0;
  if (ref && desc.rows > 10 && ref.desc.rows > 10) {
    const knn = new cv.DMatchVectorVector();
    matcher.knnMatch(ref.desc, desc, knn, 2);
    const src = [], dst = [];
    for (let i = 0; i < knn.size(); i++) {
      const m = knn.get(i);
      if (m.size() >= 2) {
        const a = m.get(0), b = m.get(1);
        if (a.distance < 0.75 * b.distance) {
          const p = ref.kp.get(a.queryIdx).pt, q = kp.get(a.trainIdx).pt;
          if (guide && ref.id === prevId && flow.length < 640) {
            const x = (p.x - guide.x) / guide.w, y = (p.y - guide.y) / guide.h;
            if (x > 0 && x < 1 && y > 0 && y < 1)
              flow.push(x, y, (q.x - p.x) / guide.w, (q.y - p.y) / guide.h);
          }
          src.push(p.x, p.y);
          dst.push(q.x, q.y);
        }
      }
      m.delete();
    }
    knn.delete();
    matches = src.length / 2;
    if (matches >= 12) {
      const s = cv.matFromArray(matches, 1, cv.CV_32FC2, src);
      const d = cv.matFromArray(matches, 1, cv.CV_32FC2, dst);
      const mask = new cv.Mat();
      const Hm = cv.findHomography(s, d, cv.RANSAC, 3, mask);
      if (!Hm.empty()) {
        for (let i = 0; i < mask.rows; i++) inliers += mask.data[i] ? 1 : 0;
        const a = Array.from(Hm.data64F);
        // Plausibilität von Bild zu Bild: keine große Drehung (auch keine
        // 180°-Verwechslung, z. B. bei sich wiederholendem Muster), kein großer
        // Maßstabssprung, keine starke Perspektive (bei echter Handbewegung
        // alles winzig: < 0,02 rad, < 1 %)
        const det2 = a[0] * a[4] - a[1] * a[3];
        const rot = Math.atan2(a[3] - a[1], a[0] + a[4]);
        const persp = (Math.abs(a[6]) + Math.abs(a[7])) * Math.max(w, h);
        const enough = strict ? inliers >= 20 && inliers >= 0.3 * matches : inliers >= 10;
        if (a[0] + a[4] > 0 && Math.abs(rot) <= 0.6 && det2 > 0.4 && det2 < 2.5 && persp <= 0.5 && enough) H = a;
      }
      s.delete(); d.delete(); mask.delete(); Hm.delete();
    }
  }
  const quads = msg.quads ? findQuads(gray) : [];
  const refId = ref ? ref.id : null;
  // Restbewegung nur bei lückenloser Kette (Referenz = vorheriger Frame);
  // sonst null (der Empfänger nimmt dann das unkompensierte Maß)
  const residual = H && refId === prevId ? residualMotion(gray, H) : null;
  let reset = false;
  let lost = false;
  if (H) {
    resetRef();
    ref = { id, kp, desc };
  } else if (empty) {
    // Nichts zum Orientieren: alte Referenz behalten, kein Fehlversuch
    lost = true;
    lostStreak++;
    kp.delete();
    desc.delete();
  } else if (!ref || lostStreak > 0 || ++failCount >= MAX_FAILS) {
    // Neue Referenz: Tracking-Kette reißt ab (neues Segment). Nach einer
    // leeren Strecke sofort, wenn das Bild nicht an die alte Stelle passt
    resetRef();
    ref = { id, kp, desc };
    reset = true;
  } else {
    kp.delete();
    desc.delete();
  }
  if (prevGray) prevGray.delete();
  prevGray = gray;
  prevId = id;
  post({ type: 'track', id, ts: msg.ts, refId, reset, lost, lowTexture: strict, H, inliers, matches, sharpness: sharp, motion, residual, flow, art, quads, width: w, height: h, features, threshold });
}

self.onmessage = async (e) => {
  const msg = e.data;
  try {
    if (msg.type === 'init') await init(msg.base, msg.version);
    else if (msg.type === 'reset') {
      resetRef();
      fastIdx = 0;
      orb?.setFastThreshold(FAST_STEPS[0]);
      // full: auch das Vergleichsbild verwerfen (nach einer Pause)
      if (msg.full) {
        prevGray?.delete();
        prevGray = null;
        prevId = null;
      }
    }
    else if (msg.type === 'track' && ready) track(msg);
    else msg.bitmap?.close?.();
  } catch (err) {
    msg.bitmap?.close?.();
    post({ type: 'error', id: msg.id, message: String(err?.message || err) });
  }
};

// Simulation einer Kamerafahrt über ausgelegte Karten für den SpreadCounter:
// Tracking (mit Fehlern), OCR-Erkennungen (mit Lesefehlern) und Wegeformen.
// Gemeinsam genutzt von tests/spread.test.js und Mess-Skripten.
import { SpreadCounter } from '../../src/lib/spread.js';
import { applyH, matInv, matMul } from '../../src/lib/geometry.js';

// Deterministischer Zufall
export function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

export const VIEW_W = 640, VIEW_H = 360;
export const CARD_W = 100; // Weltkoordinaten
export const TITLE_H = CARD_W / 11;

// Welt -> Frame. tilt: Kamera gekippt (Perspektive, um die Bildmitte)
export function pose(cx, cy, theta = 0, scale = 1, tilt = null) {
  const c = Math.cos(theta) * scale, s = Math.sin(theta) * scale;
  // p' = R*s*(p - c) + Mitte
  const P = [c, -s, VIEW_W / 2 - (c * cx - s * cy), s, c, VIEW_H / 2 - (s * cx + c * cy), 0, 0, 1];
  if (!tilt) return P;
  const [px, py] = tilt;
  const T = matMul(matMul([1, 0, VIEW_W / 2, 0, 1, VIEW_H / 2, 0, 0, 1], [1, 0, 0, 0, 1, 0, px, py, 1]), [1, 0, -VIEW_W / 2, 0, 1, -VIEW_H / 2, 0, 0, 1]);
  return matMul(T, P);
}

export function grid(names, cols, spacing = 1.25) {
  return names.map((name, i) => ({
    name,
    x: (i % cols) * CARD_W * spacing,
    y: Math.floor(i / cols) * CARD_W * 1.4 * spacing,
  }));
}

export function counts(sc) {
  return Object.fromEntries([...sc.counts().entries()].sort());
}

export function expected(cards) {
  const m = {};
  for (const c of cards) m[c.name] = (m[c.name] || 0) + 1;
  return Object.fromEntries(Object.entries(m).sort());
}

// Abweichung: {over, under} über alle Namen
export function diff(got, want) {
  let over = 0, under = 0;
  for (const n of new Set([...Object.keys(got), ...Object.keys(want)])) {
    const d = (got[n] || 0) - (want[n] || 0);
    if (d > 0) over += d;
    else under -= d;
  }
  return { over, under };
}

// Tracking-Fehler um die Bildmitte: Drehung a, Maßstab s, Verschiebung [dx, dy]
export function glitchH(a = 0, s = 1, dx = 0, dy = 0) {
  const c = Math.cos(a) * s, si = Math.sin(a) * s;
  const R = [c, -si, 0, si, c, 0, 0, 0, 1];
  const toC = [1, 0, VIEW_W / 2 + dx, 0, 1, VIEW_H / 2 + dy, 0, 0, 1];
  const fromC = [1, 0, -VIEW_W / 2, 0, 1, -VIEW_H / 2, 0, 0, 1];
  return matMul(matMul(toC, R), fromC);
}

// Kamerafahrt simulieren. path: Liste von Posen; lossAt: Frames ohne Tracking
//  drift:   zufälliger Fehler je Frame (unabhängig)
//  walk:    Zufallsdrift wie beim echten Tracking (Verschiebung, Drehung, Maßstab)
//  persp:   zusätzlich Zufallsfehler in den Perspektivtermen
//  jumpAt/jump: einmaliger Tracking-Fehler (Verschiebung in Bildpixeln)
//  glitches: Liste {at, H} beliebiger Tracking-Fehler (z. B. glitchH)
//  ocrEvery/latency: OCR nur jedes n-te Bild, Ergebnis kommt `latency` Bilder später an
//  flush:   am Ende ausstehende OCR-Ergebnisse noch ausliefern
//  skip:    wie die App: bekannte Titel (skipRegions) nicht noch einmal lesen
//  lines:   alle Textzeilen mitschicken wie der OCR-Worker (Leerstellen-Erkennung);
//           eigener Zufallsstrom, damit die Erkennungen gleich bleiben
//  hidden(id, i): Karte i in Bild id verdeckt (Hand)
//  moveAt/move: Karte move.index liegt ab Bild moveAt bei move.to
//  weitere Optionen: siehe detect()
export function simulate(cards0, path, opts = {}) {
  const { seed = 1, drift = 0, lossAt = [], walk = 0, persp = 0, jumpAt = -1, jump = [0, 0], glitches = [], ocrEvery = 1, latency = 0, flush = false, skip = false, lines = true, hidden = null, moveAt = -1, move = null } = opts;
  const r = rng(seed);
  const rl = rng(seed * 7919 + 13);
  const moved = move ? cards0.map((c, i) => (i === move.index ? { ...c, ...move.to } : c)) : cards0;
  const sc = new (opts.Counter || SpreadCounter)(opts.counter);
  let prevPose = null;
  let prevId = null;
  const pending = [];
  path.forEach((P, id) => {
    if (prevPose === null || lossAt.includes(id)) {
      sc.onTrack({ id, reset: true });
    } else {
      // H: prev-Frame -> aktueller Frame, mit Drift-Fehler
      let H = matMul(P, matInv(prevPose));
      if (drift) {
        const e = [1 + (r() - 0.5) * drift * 0.01, (r() - 0.5) * drift * 0.01, (r() - 0.5) * drift, (r() - 0.5) * drift * 0.01, 1 + (r() - 0.5) * drift * 0.01, (r() - 0.5) * drift, 0, 0, 1];
        H = matMul(e, H);
      }
      if (walk) {
        const g = () => (r() + r() + r() - 1.5) * 2;
        const a = g() * 0.0006 * walk, s = 1 + g() * 0.0006 * walk;
        H = matMul([s * Math.cos(a), -s * Math.sin(a), g() * 0.5 * walk, s * Math.sin(a), s * Math.cos(a), g() * 0.5 * walk + 0.08 * walk, 0, 0, 1], H);
      }
      if (persp) {
        const g = () => (r() + r() + r() - 1.5) * 2;
        H = matMul(glitchPersp(g() * 2e-6 * persp, g() * 2e-6 * persp), H);
      }
      if (id === jumpAt) H = matMul([1, 0, jump[0], 0, 1, jump[1], 0, 0, 1], H);
      for (const gl of glitches) if (gl.at === id) H = matMul(gl.H, H);
      sc.onTrack({ id, refId: prevId, H });
    }
    prevPose = P;
    prevId = id;
    if (id % ocrEvery === 0) {
      const cards = (moveAt >= 0 && id >= moveAt ? moved : cards0).filter((_, i) => !hidden?.(id, i));
      const regions = skip ? sc.skipRegions(id) : [];
      const dets = detect(cards, P, r, opts).filter((d) => !regions.some((s) => Math.hypot(s.cx - d.rect.cx, s.cy - d.rect.cy) < s.r));
      pending.push([id, dets, lines ? textLines(cards, P, rl) : null]);
    }
    while (pending.length && pending[0][0] <= id - latency) sc.onDetections(...pending.shift());
  });
  if (flush) while (pending.length) sc.onDetections(...pending.shift());
  return sc;
}

// Alle Textzeilen, die die Detektion im Bild findet (auch ungelesene):
// Titel und Typzeile jeder sichtbaren Karte, 5 % fehlen zufällig
export function textLines(cards, P, r) {
  const out = [];
  for (const c of cards) {
    const a = c.a || 0;
    for (const dy of [-0.6, 0.15]) {
      const px = c.x - Math.sin(a) * CARD_W * dy, py = c.y + Math.cos(a) * CARD_W * dy;
      const [fx, fy] = applyH(P, px, py);
      const [ax, ay] = applyH(P, px - Math.sin(a) * 10, py + Math.cos(a) * 10);
      if (fx < 0 || fx > VIEW_W || fy < 0 || fy > VIEW_H || r() > 0.95) continue;
      out.push([fx, fy, (TITLE_H * Math.hypot(ax - fx, ay - fy)) / 10]);
    }
  }
  return { lines: out, width: VIEW_W, height: VIEW_H };
}

export function glitchPersp(px, py) {
  const T = matMul(matMul([1, 0, VIEW_W / 2, 0, 1, VIEW_H / 2, 0, 0, 1], [1, 0, 0, 0, 1, 0, px, py, 1]), [1, 0, -VIEW_W / 2, 0, 1, -VIEW_H / 2, 0, 0, 1]);
  return T;
}

// Titel-Erkennungen, wie sie die OCR für Pose P liefern würde
//  detectProb: Anteil gelesener Titel; posNoise: Lagerauschen (px)
//  hNoise:     relatives Rauschen der Titelhöhe
//  misread:    Anteil Lesungen mit falschem Namen aus misreadNames
//  confuse:    systematische Verwechslung {from: Name, to: Name, p}
//  dupBox:     Anteil Titel, die doppelt (leicht versetzt) erkannt werden
//  risky:      gefährdete Namen (wie cards.json); ihre Titel-Lesungen haben nur
//              mit Wahrscheinlichkeit layoutProb einen Lage-Nachweis
//  textNames:  {Kartenname: Name} – zusätzliche Lesung eines gefährdeten Namens
//              ohne Nachweis aus dem Textfeld der Karte (Regeltext, Typzeile)
//  echoNames:  Karten, deren Name am Ende der eigenen Typzeile noch einmal
//              gelesen wird ("Basic Land — Forest"), mit gefälschtem Nachweis
//              (der Titel der Karte darunter sieht wie eine Typzeile aus);
//              echoAt: Lage [rechts, tiefer] relativ zum Titel in Kartenbreiten
// Karten dürfen einen eigenen Winkel `a` haben (Karte gedreht hingelegt).
export function detect(cards, P, r, { detectProb = 0.7, posNoise = 1, hNoise = 0, misread = 0, misreadNames = [], confuse = null, dupBox = 0, risky = null, layoutProb = 1, textNames = null, echoNames = null, echoAt = [0.55, 0.75] } = {}) {
  const dets = [];
  for (const c of cards) {
    if (textNames?.[c.name] && r() < detectProb) {
      const [fx, fy] = applyH(P, c.x, c.y + CARD_W * 0.3);
      const [ax, ay] = applyH(P, c.x + 10, c.y + CARD_W * 0.3);
      if (fx >= 30 && fx <= VIEW_W - 30 && fy >= 10 && fy <= VIEW_H - 10) {
        const s = Math.hypot(ax - fx, ay - fy) / 10;
        const name = textNames[c.name];
        dets.push({ name, alias: name, score: 1, conf: 0.95, risky: true, layout: null, rect: { cx: fx, cy: fy, w: 40 * s, h: TITLE_H * 0.8 * s, angle: Math.atan2(ay - fy, ax - fx) } });
      }
    }
    // Titel sitzt oben auf der Karte (bei gedrehter Karte mitgedreht)
    const a = c.a || 0;
    const tx = c.x + Math.sin(a) * CARD_W * 0.6, ty = c.y - Math.cos(a) * CARD_W * 0.6;
    if (echoNames?.includes(c.name) && r() < detectProb) {
      const ex = tx + (Math.cos(a) * echoAt[0] - Math.sin(a) * echoAt[1]) * CARD_W;
      const ey = ty + (Math.sin(a) * echoAt[0] + Math.cos(a) * echoAt[1]) * CARD_W;
      const [gx, gy] = applyH(P, ex, ey);
      const [hx, hy] = applyH(P, ex + Math.cos(a) * 10, ey + Math.sin(a) * 10);
      const s = Math.hypot(hx - gx, hy - gy) / 10;
      if (gx >= 30 && gx <= VIEW_W - 30 && gy >= 10 && gy <= VIEW_H - 10)
        dets.push({ name: c.name, alias: c.name, score: 1, conf: 0.95, risky: true, layout: 'type', rect: { cx: gx + (r() - 0.5) * posNoise * 2, cy: gy + (r() - 0.5) * posNoise * 2, w: 40 * s, h: TITLE_H * s, angle: Math.atan2(hy - gy, hx - gx) } });
    }
    const [fx, fy] = applyH(P, tx, ty);
    if (fx < 30 || fx > VIEW_W - 30 || fy < 10 || fy > VIEW_H - 10) continue;
    if (r() > detectProb) continue;
    // Maßstab und Leserichtung im Bild an der Stelle des Titels
    const [ax, ay] = applyH(P, tx + Math.cos(a) * 10, ty + Math.sin(a) * 10);
    const [bx, by] = applyH(P, tx - Math.sin(a) * 10, ty + Math.cos(a) * 10);
    const angle = Math.atan2(ay - fy, ax - fx);
    const scale = (Math.hypot(ax - fx, ay - fy) + Math.hypot(bx - fx, by - fy)) / 20;
    let name = c.name, score = 1, conf = 0.96;
    if (confuse && name === confuse.from && r() < confuse.p) name = confuse.to;
    else if (misread && misreadNames.length && r() < misread) {
      name = misreadNames[Math.floor(r() * misreadNames.length)];
      score = 0.86 + r() * 0.14;
      conf = 0.8 + r() * 0.19;
    }
    const h = TITLE_H * scale * (hNoise ? 1 + (r() - 0.5) * 2 * hNoise : 1);
    const det = { name, alias: name, score, conf, rect: { cx: fx + (r() - 0.5) * posNoise * 2, cy: fy + (r() - 0.5) * posNoise * 2, w: 60 * scale, h, angle } };
    if (risky?.includes(name)) Object.assign(det, { risky: true, layout: r() < layoutProb ? 'type' : null });
    dets.push(det);
    if (dupBox && r() < dupBox) {
      const off = (0.1 + r() * 0.25) * CARD_W * scale;
      dets.push({ ...det, rect: { ...det.rect, cx: det.rect.cx + Math.cos(angle) * off, cy: det.rect.cy + Math.sin(angle) * off } });
    }
  }
  return dets;
}

// Schlangenlinie über ein Raster
export function snake(cards, { step = 25, scale = 1.6, theta = 0.05, rowStep = 70, zoom = null, tilt = null } = {}) {
  const xs = cards.map((c) => c.x), ys = cards.map((c) => c.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys) - 60, y1 = Math.max(...ys);
  const path = [];
  let dir = 1;
  let i = 0;
  for (let y = y0; y <= y1 + 1; y += rowStep) {
    const row = [];
    for (let x = x0; x <= x1 + 1; x += step, i++) row.push(pose(x, y, theta, zoom ? zoom(i) : scale, tilt ? tilt(i) : null));
    if (dir < 0) row.reverse();
    path.push(...row);
    dir = -dir;
  }
  return path;
}

// Kamera schwebt mit leichtem Wackeln über den Karten
export function hover(cards, frames = 24, scale = 1.3) {
  const cx = cards.reduce((s, c) => s + c.x, 0) / cards.length;
  const cy = cards.reduce((s, c) => s + c.y, 0) / cards.length - 40;
  return Array.from({ length: frames }, (_, i) => pose(cx + Math.sin(i / 3) * 25, cy + Math.cos(i / 4) * 15, 0.03 * Math.sin(i / 5), scale));
}

// Mehrfach hin und zurück
export function loops(path, n) {
  const out = [];
  for (let k = 0; k < n; k++) out.push(...(k % 2 ? path.slice().reverse() : path));
  return out;
}

// ---------- Einfarbiger Untergrund: Lücken ohne Tracking ----------

// Sichtbarer Anteil einer Karte (100 × 140) im Bild
export function visibleShare(P, c) {
  const pts = [[c.x - 50, c.y - 70], [c.x + 50, c.y - 70], [c.x + 50, c.y + 70], [c.x - 50, c.y + 70]].map(([x, y]) => applyH(P, x, y));
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const vis = Math.max(0, Math.min(VIEW_W, x1) - Math.max(0, x0)) * Math.max(0, Math.min(VIEW_H, y1) - Math.max(0, y0));
  return vis / ((x1 - x0) * (y1 - y0));
}

// Wie der Vision-Worker auf einfarbigem Untergrund: Bilder ohne Karte haben
// keine Punkte ("leer", kein neues Bezugsbild). Das erste Bild mit Karten
// knüpft ans letzte Bezugsbild an, wenn es dieselbe Stelle zeigt, sonst
// beginnt ein neues Segment.
export function simulateGaps(cards, path, { seed = 1, detectProb = 0.7, ocrEvery = 6, latency = 6, Counter = SpreadCounter, lines = true } = {}) {
  const r = rng(seed);
  const rl = rng(seed * 7919 + 13);
  const sc = new Counter();
  let ref = null; // {id, P, cards}
  let lost = false;
  const pending = [];
  path.forEach((P, id) => {
    const seen = new Set(cards.filter((c) => visibleShare(P, c) > 0.15));
    if (!seen.size) {
      lost = true;
      sc.onTrack({ id, refId: ref?.id, H: null });
    } else {
      if (!ref || (lost && ![...seen].some((c) => ref.cards.has(c)))) sc.onTrack({ id, reset: true });
      else sc.onTrack({ id, refId: ref.id, H: matMul(P, matInv(ref.P)) });
      ref = { id, P, cards: seen };
      lost = false;
    }
    if (id % ocrEvery === 0) pending.push([id, detect(cards, P, r, { detectProb, posNoise: 1 }), lines ? textLines(cards, P, rl) : null]);
    while (pending.length && pending[0][0] <= id - latency) sc.onDetections(...pending.shift());
  });
  while (pending.length) sc.onDetections(...pending.shift());
  return sc;
}

// 3×2-Gruppe ab x0
export function group(names, x0) {
  return names.map((name, i) => ({ name, x: x0 + (i % 3) * 125, y: Math.floor(i / 3) * 175 }));
}

// Nah gefilmt, zweimal hin und zurück über beide Reihen und die Lücke
export function gapPath(cards, seed) {
  const r = rng(seed * 7);
  const x1 = Math.max(...cards.map((c) => c.x)) + 100;
  const path = [];
  let dir = 1;
  for (let k = 0; k < 4; k++)
    for (const y of [-60, 115]) {
      const row = [];
      for (let x = -100, i = 0; x <= x1; i++) {
        row.push(pose(x, y, 0.03, 2.0));
        x += 14 * (1 + 0.3 * Math.sin(i / 9 + r() * 0.5));
      }
      if (dir < 0) row.reverse();
      path.push(...row);
      dir = -dir;
    }
  return path;
}

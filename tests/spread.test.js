import { describe, it, expect } from 'vitest';
import { SpreadCounter } from '../src/lib/spread.js';
import { applyH, matInv, matMul } from '../src/lib/geometry.js';

// Deterministischer Zufall
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

const VIEW_W = 640, VIEW_H = 360;
const CARD_W = 100; // Weltkoordinaten
const TITLE_H = CARD_W / 11;

// Welt -> Frame
function pose(cx, cy, theta = 0, scale = 1) {
  const c = Math.cos(theta) * scale, s = Math.sin(theta) * scale;
  // p' = R*s*(p - c) + Mitte
  return [c, -s, VIEW_W / 2 - (c * cx - s * cy), s, c, VIEW_H / 2 - (s * cx + c * cy), 0, 0, 1];
}

function grid(names, cols, spacing = 1.25) {
  return names.map((name, i) => ({
    name,
    x: (i % cols) * CARD_W * spacing,
    y: Math.floor(i / cols) * CARD_W * 1.4 * spacing,
  }));
}

function counts(sc) {
  return Object.fromEntries([...sc.counts().entries()].sort());
}

function expected(cards) {
  const m = {};
  for (const c of cards) m[c.name] = (m[c.name] || 0) + 1;
  return Object.fromEntries(Object.entries(m).sort());
}

// Kamerafahrt simulieren. path: Liste von Posen; lossAt: Frames ohne Tracking
//  drift:   zufälliger Fehler je Frame (unabhängig)
//  walk:    Zufallsdrift wie beim echten Tracking (Verschiebung, Drehung, Maßstab)
//  jumpAt/jump: einmaliger Tracking-Fehler (Verschiebung in Bildpixeln)
//  ocrEvery/latency: OCR nur jedes n-te Bild, Ergebnis kommt `latency` Bilder später an
function simulate(cards, path, { seed = 1, detectProb = 0.7, drift = 0, lossAt = [], posNoise = 1, walk = 0, jumpAt = -1, jump = [0, 0], ocrEvery = 1, latency = 0 } = {}) {
  const r = rng(seed);
  const sc = new SpreadCounter();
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
      if (id === jumpAt) H = matMul([1, 0, jump[0], 0, 1, jump[1], 0, 0, 1], H);
      sc.onTrack({ id, refId: prevId, H });
    }
    prevPose = P;
    prevId = id;
    if (id % ocrEvery === 0) pending.push([id, detect(cards, P, r, { detectProb, posNoise })]);
    while (pending.length && pending[0][0] <= id - latency) sc.onDetections(...pending.shift());
  });
  return sc;
}

// Titel-Erkennungen, wie sie die OCR für Pose P liefern würde
function detect(cards, P, r, { detectProb, posNoise }) {
  const scale = Math.hypot(P[0], P[3]);
  const angle = Math.atan2(P[3], P[0]);
  const dets = [];
  for (const c of cards) {
    // Titel sitzt oben auf der Karte
    const [fx, fy] = applyH(P, c.x, c.y - CARD_W * 0.6);
    if (fx < 30 || fx > VIEW_W - 30 || fy < 10 || fy > VIEW_H - 10) continue;
    if (r() > detectProb) continue;
    dets.push({
      name: c.name,
      alias: c.name,
      score: 1,
      conf: 0.96,
      rect: { cx: fx + (r() - 0.5) * posNoise * 2, cy: fy + (r() - 0.5) * posNoise * 2, w: 60 * scale, h: TITLE_H * scale, angle },
    });
  }
  return dets;
}

// Schlangenlinie über ein Raster
function snake(cards, { step = 25, scale = 1.6, theta = 0.05, rowStep = 70 } = {}) {
  const xs = cards.map((c) => c.x), ys = cards.map((c) => c.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys) - 60, y1 = Math.max(...ys);
  const path = [];
  let dir = 1;
  for (let y = y0; y <= y1 + 1; y += rowStep) {
    const row = [];
    for (let x = x0; x <= x1 + 1; x += step) row.push(pose(x, y, theta, scale));
    if (dir < 0) row.reverse();
    path.push(...row);
    dir = -dir;
  }
  return path;
}

// Kamera schwebt mit leichtem Wackeln über den Karten
function hover(cards, frames = 24, scale = 1.3) {
  const cx = cards.reduce((s, c) => s + c.x, 0) / cards.length;
  const cy = cards.reduce((s, c) => s + c.y, 0) / cards.length - 40;
  return Array.from({ length: frames }, (_, i) => pose(cx + Math.sin(i / 3) * 25, cy + Math.cos(i / 4) * 15, 0.03 * Math.sin(i / 5), scale));
}

// Mehrfach hin und zurück
function loops(path, n) {
  const out = [];
  for (let k = 0; k < n; k++) out.push(...(k % 2 ? path.slice().reverse() : path));
  return out;
}

// ---------- Einfarbiger Untergrund: Lücken ohne Tracking ----------

// Sichtbarer Anteil einer Karte (100 × 140) im Bild
function visibleShare(P, c) {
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
function simulateGaps(cards, path, { seed = 1, detectProb = 0.7, ocrEvery = 6, latency = 6 } = {}) {
  const r = rng(seed);
  const sc = new SpreadCounter();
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
    if (id % ocrEvery === 0) pending.push([id, detect(cards, P, r, { detectProb, posNoise: 1 })]);
    while (pending.length && pending[0][0] <= id - latency) sc.onDetections(...pending.shift());
  });
  while (pending.length) sc.onDetections(...pending.shift());
  return sc;
}

// 3×2-Gruppe ab x0
function group(names, x0) {
  return names.map((name, i) => ({ name, x: x0 + (i % 3) * 125, y: Math.floor(i / 3) * 175 }));
}

// Nah gefilmt, zweimal hin und zurück über beide Reihen und die Lücke
function gapPath(cards, seed) {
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

const GROUP_A = ['Sol Ring', 'Opt', 'Ponder', 'Forest', 'Brainstorm', 'Counterspell'];

const NAMES = [
  'Lightning Bolt', 'Counterspell', 'Sol Ring', 'Sol Ring',
  'Brainstorm', 'Ponder', 'Dark Ritual', 'Lightning Bolt',
  'Serra Angel', 'Shivan Dragon', 'Opt', 'Thoughtseize',
];

describe('SpreadCounter', () => {
  it('zählt jede Karte beim Überfahren genau einmal, Duplikate korrekt', () => {
    const cards = grid(NAMES, 4);
    const sc = simulate(cards, snake(cards));
    expect(counts(sc)).toEqual(expected(cards));
  });

  it('mehrfaches Hin- und Herfahren erzeugt keine Doppelzählung', () => {
    const cards = grid(NAMES, 4);
    const p = snake(cards);
    const sc = simulate(cards, [...p, ...p.slice().reverse(), ...p], { seed: 7 });
    expect(counts(sc)).toEqual(expected(cards));
  });

  it('robust gegen Drift im Tracking', () => {
    const cards = grid(NAMES, 4);
    const p = snake(cards, { step: 20 });
    const sc = simulate(cards, [...p, ...p.slice().reverse()], { seed: 3, drift: 1.2 });
    expect(counts(sc)).toEqual(expected(cards));
  });

  it('Tracking-Verlust: Segment wird über bekannte Karten wieder eingefügt', () => {
    const cards = grid(NAMES, 4);
    const p = snake(cards);
    const sc = simulate(cards, [...p, ...p], { seed: 11, lossAt: [Math.floor(p.length * 0.5), p.length + 3] });
    expect(counts(sc)).toEqual(expected(cards));
    expect(sc.segmentCount).toBe(1);
  });

  it('gleiche Karten nebeneinander (gleichzeitig im Bild) zählen doppelt', () => {
    const cards = [
      { name: 'Island', x: 0, y: 0 },
      { name: 'Island', x: 120, y: 0 },
      { name: 'Island', x: 240, y: 0 },
      { name: 'Forest', x: 360, y: 0 },
    ];
    const sc = simulate(cards, snake(cards, { scale: 1.0 }), { seed: 5 });
    expect(counts(sc)).toEqual({ Forest: 1, Island: 3 });
  });

  it('überlappend aufgefächerte Karten (nur Titel sichtbar)', () => {
    // Titel im Abstand von ~0.25 Kartenhöhen untereinander
    const cards = ['Opt', 'Opt', 'Ponder', 'Opt', 'Brainstorm'].map((name, i) => ({ name, x: 0, y: i * CARD_W * 0.35 }));
    const sc = simulate(cards, hover(cards), { seed: 9 });
    expect(counts(sc)).toEqual({ Brainstorm: 1, Opt: 3, Ponder: 1 });
  });

  it('Stresstest: ≥ 97 % exakte Zählungen über viele Zufallsläufe', () => {
    const cards = grid(NAMES, 4);
    const p = snake(cards);
    const fan = ['Opt', 'Opt', 'Ponder', 'Opt', 'Brainstorm'].map((name, i) => ({ name, x: 0, y: i * CARD_W * 0.35 }));
    const scen = [
      (seed) => [cards, simulate(cards, [...p, ...p.slice().reverse()], { seed, detectProb: 0.5 })],
      (seed) => [cards, simulate(cards, [...p, ...p], { seed, lossAt: [Math.floor(p.length * (0.2 + (seed % 7) / 10))] })],
      (seed) => [fan, simulate(fan, hover(fan), { seed })],
      (seed) => [cards, simulate(cards, p, { seed, drift: 0.8 })],
    ];
    let ok = 0, total = 0;
    for (const f of scen)
      for (let seed = 100; seed < 125; seed++) {
        const [c, sc] = f(seed);
        total++;
        if (JSON.stringify(counts(sc)) === JSON.stringify(expected(c))) ok++;
      }
    expect(ok / total).toBeGreaterThanOrEqual(0.97);
  });

  // Wie am Handy: OCR-Ergebnis kommt einige Tracking-Bilder später an, und die
  // Bildkette driftet. Die Korrektur muss für die folgenden Bilder erhalten bleiben.
  it('langes Hin- und Herfahren mit OCR-Verzögerung und Drift: exakt, Overlay bleibt auf den Karten', () => {
    const cards = grid(NAMES, 4);
    const p = snake(cards, { step: 12 });
    const path = loops(p, 6);
    for (const seed of [1, 2, 3, 4, 5]) {
      const sc = simulate(cards, path, { seed, walk: 3, ocrEvery: 6, latency: 6 });
      expect(counts(sc)).toEqual(expected(cards));
      expect(sc.stats.corrections).toBeGreaterThan(0);
      // Markierungen im letzten Bild liegen auf den echten Titeln
      const last = path.length - 1;
      const P = path[last];
      const scale = Math.hypot(P[0], P[3]);
      const vis = sc.visibleInstances(last).filter((v) => v.x > 0 && v.x < VIEW_W && v.y > 0 && v.y < VIEW_H);
      expect(vis.length).toBeGreaterThan(0);
      for (const v of vis) {
        const err = Math.min(...cards.filter((c) => c.name === v.name).map((c) => {
          const [fx, fy] = applyH(P, c.x, c.y - CARD_W * 0.6);
          return Math.hypot(fx - v.x, fy - v.y);
        }));
        expect(err / (CARD_W * scale)).toBeLessThan(0.3);
      }
    }
  });

  it('Tracking-Sprung: bekannte Karten an falscher Stelle → neu ausrichten statt neu zählen', () => {
    const cards = grid(NAMES, 4);
    const path = loops(snake(cards, { step: 12 }), 3);
    let ok = 0, relocalized = 0, merged = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const sc = simulate(cards, path, { seed, ocrEvery: 6, latency: 6, jumpAt: 200, jump: [240, 0] });
      if (JSON.stringify(counts(sc)) === JSON.stringify(expected(cards))) ok++;
      relocalized += sc.stats.relocalized;
      merged += sc.stats.merged;
    }
    expect(ok / 20).toBeGreaterThanOrEqual(0.8);
    expect(relocalized).toBeGreaterThan(0);
    expect(merged).toBeGreaterThan(0); // vor der Neuausrichtung angelegte Phantome wurden verschmolzen
  });

  it('gleich aussehende Reihen (Playsets in Spalten, Länder) werden nicht aufeinandergelegt', () => {
    // nah gefilmt: immer nur eine Reihe im Bild
    const playsets = grid(Array.from({ length: 12 }, (_, i) => ['Opt', 'Ponder', 'Brainstorm', 'Counterspell'][i % 4]), 4);
    for (const seed of [1, 2, 3, 4, 5]) {
      const sc = simulate(playsets, loops(snake(playsets, { step: 12, scale: 2.4, rowStep: 60 }), 4), { seed, walk: 3, ocrEvery: 6, latency: 6 });
      expect(counts(sc)).toEqual(expected(playsets));
    }
    const lands = grid(Array.from({ length: 12 }, (_, i) => ['Forest', 'Island', 'Mountain', 'Swamp'][i % 4]), 4, 1.1);
    for (const seed of [1, 2, 3, 4, 5]) {
      const sc = simulate(lands, loops(snake(lands, { step: 12, scale: 2.4, rowStep: 50 }), 4), { seed, walk: 1, ocrEvery: 6, latency: 6 });
      for (const [name, n] of Object.entries(expected(lands))) expect(sc.counts().get(name)).toBeGreaterThanOrEqual(n);
    }
  });

  it('weiteres Exemplar eines bekannten Namens zählt erst nach zwei Lesungen', () => {
    const sc = new SpreadCounter();
    sc.onTrack({ id: 0, reset: true });
    const det = (cx) => ({ name: 'Sol Ring', alias: 'Sol Ring', score: 1, conf: 0.99, rect: { cx, cy: 100, w: 60, h: TITLE_H, angle: 0 } });
    sc.onDetections(0, [det(100)]);
    expect(sc.counts().get('Sol Ring')).toBe(1); // erstes Exemplar sofort
    sc.onTrack({ id: 1, refId: 0, H: [1, 0, 0, 0, 1, 0, 0, 0, 1] });
    sc.onDetections(1, [det(400)]);
    expect(sc.counts().get('Sol Ring')).toBe(1); // zweites noch nicht
    sc.onTrack({ id: 2, refId: 1, H: [1, 0, 0, 0, 1, 0, 0, 0, 1] });
    sc.onDetections(2, [det(100), det(400)]);
    expect(sc.counts().get('Sol Ring')).toBe(2);
  });

  it('leere Fläche zwischen zwei Gruppen: gleiche Namen in beiden Gruppen zählen doppelt', () => {
    const groupsB = [
      ['Dark Ritual', 'Lightning Bolt', 'Serra Angel', 'Thoughtseize', 'Duress', 'Llanowar Elves'],
      ['Dark Ritual', 'Sol Ring', 'Serra Angel', 'Thoughtseize', 'Opt', 'Forest'],
      ['Sol Ring', 'Dark Ritual', 'Opt', 'Serra Angel', 'Forest', 'Ponder'],
    ];
    for (const B of groupsB) {
      const cards = [...group(GROUP_A, 0), ...group(B, 950)];
      for (const seed of [1, 2, 3, 4, 5]) {
        const sc = simulateGaps(cards, gapPath(cards, seed), { seed });
        expect(counts(sc)).toEqual(expected(cards));
      }
    }
  });

  it('zwei identische Gruppen über eine leere Fläche: nie zu viel', () => {
    // nicht unterscheidbar, ob dieselbe Gruppe zweimal oder zwei Gruppen
    const cards = [...group(GROUP_A, 0), ...group(GROUP_A, 950)];
    for (const seed of [1, 2, 3]) {
      const got = simulateGaps(cards, gapPath(cards, seed), { seed }).counts();
      for (const name of GROUP_A) {
        expect(got.get(name)).toBeGreaterThanOrEqual(1);
        expect(got.get(name)).toBeLessThanOrEqual(2);
      }
    }
  });

  // Segment direkt füttern: neues Segment, jede Karte zweimal gelesen
  const read = (sc, id, cards) => {
    const dets = () => cards.map(([name, cx, cy, angle = 0]) => ({ name, alias: name, score: 1, conf: 0.99, rect: { cx, cy, w: 60, h: TITLE_H, angle } }));
    sc.onTrack({ id, reset: true });
    sc.onDetections(id, dets());
    sc.onTrack({ id: id + 0.5, refId: id, H: [1, 0, 0, 0, 1, 0, 0, 0, 1] });
    sc.onDetections(id + 0.5, dets());
  };

  it('Einfügen nur, wenn die Drehung zu den Leserichtungen passt', () => {
    const sc = new SpreadCounter();
    read(sc, 0, [['Sol Ring', 100, 100], ['Opt', 225, 100]]);
    // gleiche Namen, aber um 90° verdreht angeordnet, Titel trotzdem waagerecht
    read(sc, 1, [['Opt', 100, 100], ['Sol Ring', 100, 225]]);
    expect(sc.segmentCount).toBe(2);
    expect(counts(sc)).toEqual({ Opt: 1, 'Sol Ring': 1 });
  });

  it('zwei verschiedene Karten liegen nicht am selben Platz: kein Einfügen, gleiche Namen zählen doppelt', () => {
    const sc = new SpreadCounter();
    read(sc, 0, [['Sol Ring', 100, 100], ['Opt', 225, 100], ['Ponder', 350, 100], ['Duress', 100, 275]]);
    // Sol Ring und Opt passen, aber dann lägen Brainstorm auf Ponder und Shock auf Duress
    read(sc, 1, [['Sol Ring', 100, 100], ['Opt', 225, 100], ['Brainstorm', 350, 100], ['Shock', 100, 275]]);
    expect(sc.segmentCount).toBe(2);
    expect(counts(sc)).toEqual({ Brainstorm: 1, Duress: 1, Opt: 2, Ponder: 1, Shock: 1, 'Sol Ring': 2 });
  });

  it('ein einzelner Widerspruch (Lesefehler?) verhindert das Einfügen, zählt aber nicht doppelt', () => {
    const sc = new SpreadCounter();
    read(sc, 0, [['Sol Ring', 100, 100], ['Opt', 225, 100], ['Ponder', 350, 100]]);
    read(sc, 1, [['Sol Ring', 100, 100], ['Opt', 225, 100], ['Brainstorm', 350, 100]]);
    expect(sc.segmentCount).toBe(2);
    expect(counts(sc)).toEqual({ Brainstorm: 1, Opt: 1, Ponder: 1, 'Sol Ring': 1 });
  });

  it('Handy während des Abrisses gedreht: Segment wird trotzdem eingefügt', () => {
    const cards = grid(NAMES, 4);
    const p1 = snake(cards, { theta: 0.05 });
    const p2 = snake(cards, { theta: 0.5 }); // ~26° gedreht
    for (const seed of [1, 2, 3]) {
      const sc = simulate(cards, [...p1, ...p2], { seed, lossAt: [p1.length] });
      expect(counts(sc)).toEqual(expected(cards));
      expect(sc.segmentCount).toBe(1);
    }
  });

  it('unbekanntes Bezugsbild: neues Segment statt stiller Kette ins Leere', () => {
    const sc = new SpreadCounter();
    sc.onTrack({ id: 0, reset: true });
    expect(sc.onTrack({ id: 5, refId: 99, H: [1, 0, 3, 0, 1, 0, 0, 0, 1] })).toBe(true);
    expect(sc.frameTransform(5)).not.toBe(null);
    expect(sc.onTrack({ id: 6, refId: 5, H: [1, 0, 3, 0, 1, 0, 0, 0, 1] })).toBe(true);
  });

  it('Overlay-Daten und Skip-Regionen', () => {
    const cards = grid(NAMES.slice(0, 4), 4);
    const path = snake(cards);
    const sc = simulate(cards, path, { detectProb: 1 });
    const vis = sc.visibleInstances(path.length - 1);
    expect(vis.length).toBeGreaterThan(0);
    expect(sc.skipRegions(path.length - 1).length).toBeGreaterThan(0);
  });
});

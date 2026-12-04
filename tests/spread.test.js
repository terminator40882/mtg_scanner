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
function simulate(cards, path, { seed = 1, detectProb = 0.7, drift = 0, lossAt = [], posNoise = 1 } = {}) {
  const r = rng(seed);
  const sc = new SpreadCounter();
  let prevPose = null;
  let prevId = null;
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
      sc.onTrack({ id, refId: prevId, H });
    }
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
    sc.onDetections(id, dets);
    prevPose = P;
    prevId = id;
  });
  return sc;
}

// Schlangenlinie über ein Raster
function snake(cards, { step = 25, scale = 1.6, theta = 0.05 } = {}) {
  const xs = cards.map((c) => c.x), ys = cards.map((c) => c.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys) - 60, y1 = Math.max(...ys);
  const path = [];
  let dir = 1;
  for (let y = y0; y <= y1 + 1; y += 70) {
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

  it('Overlay-Daten und Skip-Regionen', () => {
    const cards = grid(NAMES.slice(0, 4), 4);
    const path = snake(cards);
    const sc = simulate(cards, path, { detectProb: 1 });
    const vis = sc.visibleInstances(path.length - 1);
    expect(vis.length).toBeGreaterThan(0);
    expect(sc.skipRegions(path.length - 1).length).toBeGreaterThan(0);
  });
});

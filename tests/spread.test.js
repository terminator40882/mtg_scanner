import { describe, it, expect } from 'vitest';
import { SpreadCounter } from '../src/lib/spread.js';
import { applyH, matInv, matMul } from '../src/lib/geometry.js';
import { VIEW_W, VIEW_H, CARD_W, TITLE_H, pose, grid, counts, expected, simulate, snake, hover, loops, simulateGaps, group, gapPath, glitchH, glitchPersp, rng } from './helpers/spread-sim.js';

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

  // Echtes Video: Nach schnellen Schwenks liegt die Karte der Auslage nicht
  // mehr maßstabsgetreu (Perspektive, Abstand). Bekannte Karten erscheinen
  // 1–2 Kartenbreiten versetzt, und der Versatz ändert sich über das Bild.
  // Eine starre Korrektur passt nicht. Früher wurde jede Karte doppelt gezählt.
  it('verzerrte Karte: alle bekannten Karten ungleichmäßig versetzt → dieselben Karten', () => {
    const names = ['Negate', 'Terminate', 'Radiate', 'Opt', 'Ponder', 'Twinferno', 'Sol Ring', 'Counterspell'];
    const pos = names.map((n, i) => [100 + (i % 4) * 125, 100 + Math.floor(i / 4) * 175]);
    const det = (name, cx, cy) => ({ name, alias: name, score: 1, conf: 0.96, rect: { cx, cy, w: 60, h: TITLE_H, angle: 0 } });
    const sc = new SpreadCounter();
    const I = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    let id = 0;
    const frame = (f) => {
      sc.onTrack(id ? { id, refId: id - 1, H: I } : { id, reset: true });
      sc.onDetections(id, names.map((n, i) => det(n, ...f(pos[i]))), null);
      id++;
    };
    for (let k = 0; k < 6; k++) frame(([x, y]) => [x, y]);
    for (let k = 0; k < 6; k++) frame(([x, y]) => [x + 70 + 0.25 * x, y + 20 + 0.1 * x]);
    expect(counts(sc)).toEqual(Object.fromEntries(names.map((n) => [n, 1]).sort()));
  });

  it('verzerrte Karte, Gegenprobe: gleiche Gruppe daneben zählt doppelt', () => {
    const G = ['Negate', 'Terminate', 'Radiate', 'Opt', 'Ponder', 'Twinferno'];
    for (const gap of [400, 600]) {
      const cards = [...group(G, 0), ...group(G, gap)];
      for (let seed = 1; seed <= 5; seed++) {
        const sc = simulate(cards, snake(cards, { step: 10 }), { seed, ocrEvery: 3, latency: 3 });
        expect(counts(sc), `gap ${gap} seed ${seed}`).toEqual(expected(cards));
      }
    }
  });

  // Nahaufnahme: immer nur eine Karte im Bild, keine zweite Karte, an der sich
  // die Kameraposition ausrichten könnte. Ein Tracking-Sprung verschiebt die
  // Position um fast eine Kartenbreite. Früher: Karte doppelt gezählt, ihr
  // altes Label schwebte an einer leeren Stelle.
  it('Nahaufnahme mit Drift: alte Karte an leerer Stelle + gleichnamige daneben → dieselbe Karte', () => {
    const cards = ['Lightning Bolt', 'Counterspell', 'Sol Ring', 'Ponder', 'Brainstorm'].map((name, i) => ({ name, x: i * 250, y: 0 }));
    const row = [];
    for (let x = -40; x <= 1040; x += 10) row.push(pose(x, -60, 0.02, 2.5));
    const path = loops(row, 4);
    for (const [jump, walk] of [[[200, 0], 0], [[300, 0], 0], [[200, 30], 6]]) {
      for (let seed = 1; seed <= 8; seed++) {
        const sc = simulate(cards, path, { seed, ocrEvery: 4, latency: 4, jumpAt: 150, jump, walk });
        expect(counts(sc), `seed ${seed} jump ${jump}`).toEqual(expected(cards));
        expect(sc.stats.driftFixes).toBeGreaterThan(0);
        // Kein Geister-Label: Was das Overlay im letzten Bild zeigt, liegt auf einem Titel
        const last = path.length - 1;
        const P = path[last];
        const scale = Math.hypot(P[0], P[3]);
        const vis = sc.visibleInstances(last).filter((v) => !v.stale && v.x > 0 && v.x < VIEW_W && v.y > 0 && v.y < VIEW_H);
        for (const v of vis) {
          const c = cards.find((q) => q.name === v.name);
          const [fx, fy] = applyH(P, c.x, c.y - CARD_W * 0.6);
          expect(Math.hypot(fx - v.x, fy - v.y) / (CARD_W * scale), `${v.name} seed ${seed}`).toBeLessThan(0.3);
        }
      }
      // Gegenprobe: Ohne Textzeilen (keine Leerstellen) bleibt nach Sprung und
      // Drift manches doppelt. Den reinen Sprung löst schon die Gegenhypothese.
      if (walk) {
        const old = Array.from({ length: 8 }, (_, i) => simulate(cards, path, { seed: i + 1, ocrEvery: 4, latency: 4, jumpAt: 150, jump, walk, lines: false }));
        expect(old.filter((sc) => JSON.stringify(counts(sc)) === JSON.stringify(expected(cards))).length).toBeLessThan(8);
      }
    }
  });

  it('Overlay: Karte, an deren Stelle wiederholt nichts liegt, wird nicht angezeigt', () => {
    const cards = grid(['Opt', 'Ponder', 'Sol Ring', 'Brainstorm'], 2);
    const path = hover(cards, 40);
    // Sol Ring wird ab Bild 20 weggenommen (keine Erkennung, keine Textzeile)
    const sc = simulate(cards, path, { seed: 3, hidden: (id, i) => id >= 20 && i === 2 });
    const vis = sc.visibleInstances(path.length - 1);
    expect(vis.find((v) => v.name === 'Sol Ring')?.stale).toBe(true);
    expect(vis.filter((v) => v.name !== 'Sol Ring').every((v) => !v.stale)).toBe(true);
    expect(counts(sc)).toEqual(expected(cards)); // gezählt bleibt gezählt
    expect(sc.skipRegions(path.length - 1, 1).length).toBe(3);
  });

  it('Karte während des Scans verschoben: zählt einmal, Markierung zieht mit', () => {
    const cards = grid(['Opt', 'Ponder', 'Sol Ring', 'Brainstorm'], 2);
    const to = { x: cards[2].x + 90, y: cards[2].y + 20 };
    let moved = 0;
    for (let seed = 1; seed <= 8; seed++) {
      const path = hover(cards, 60);
      const sc = simulate(cards, path, { seed, moveAt: 25, move: { index: 2, to } });
      expect(counts(sc), `seed ${seed}`).toEqual(expected(cards));
      expect(sc.instances.filter((i) => i.name === 'Sol Ring').length).toBe(1);
      const P = path[path.length - 1];
      const ring = sc.visibleInstances(path.length - 1).find((v) => v.name === 'Sol Ring');
      const [fx, fy] = applyH(P, to.x, to.y - CARD_W * 0.6);
      expect(Math.hypot(ring.x - fx, ring.y - fy) / (CARD_W * Math.hypot(P[0], P[3]))).toBeLessThan(0.3);
      expect(ring.stale).toBe(false);
      moved += sc.stats.moved;
    }
    expect(moved).toBeGreaterThan(0);
  });

  it('Hand verdeckt eine von zwei gleichen Karten: beide bleiben gezählt', () => {
    const cards = grid(['Sol Ring', 'Sol Ring', 'Opt', 'Ponder'], 2);
    for (let seed = 1; seed <= 8; seed++) {
      const sc = simulate(cards, hover(cards, 60), { seed, hidden: (id, i) => id >= 15 && id < 40 && i === 0 });
      expect(counts(sc), `seed ${seed}`).toEqual(expected(cards));
    }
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
      expect(counts(sc)).toEqual(expected(lands));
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

  it('leere Fläche, wenige Lesungen: Gruppe B sammelt ihre Lesungen über alle Anfahrten', () => {
    // nur 45 % der Titel gelesen; jede Anfahrt von B beginnt ein neues Segment.
    // Vorher 6/30 exakt (Lesungen auf Bruchstücke verteilt), jetzt 27/30
    const A = ['Sol Ring', 'Ponder', 'Counterspell', 'Forest', 'Brainstorm', 'Lightning Bolt'];
    const B = ['Dark Ritual', 'Lightning Bolt', 'Serra Angel', 'Sol Ring', 'Thoughtseize', 'Forest'];
    const cards = [...group(A, 0), ...group(B, 950)];
    let ok = 0;
    for (let seed = 1; seed <= 10; seed++) {
      const got = counts(simulateGaps(cards, gapPath(cards, seed), { seed, detectProb: 0.45 }));
      for (const n of Object.keys(got)) expect(got[n]).toBeLessThanOrEqual(expected(cards)[n]);
      if (JSON.stringify(got) === JSON.stringify(expected(cards))) ok++;
    }
    expect(ok).toBeGreaterThanOrEqual(8);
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

// Härtetests: schwierige Aufnahme-Situationen, jeweils über mehrere Zufallsläufe.
// Gezählt wird, wie viele Läufe exakt stimmen (Messwerte im Kommentar: vorher → jetzt
// bei 20 Läufen).
describe('SpreadCounter: echtes Video (geschindelte Spalten, Commander)', () => {
  const I = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const det = (name, cx, cy, o = {}) => ({ name, alias: name, score: 1, conf: 0.96, rect: { cx, cy, w: 60, h: TITLE_H, angle: 0 }, ...o });
  const run = (sc, frames) => {
    let id = sc.lastId ?? 0;
    for (const f of frames) {
      if (f === 'reset') sc.onTrack({ id: id++, reset: true });
      else {
        sc.onTrack(id ? { id, refId: id - 1, H: I } : { id, reset: true });
        sc.onDetections(id++, f, null);
      }
    }
    sc.lastId = id;
    return sc;
  };
  const deckLimit = (n) => (/^(island|mountain)$/i.test(n) ? Infinity : 1);

  it('Commander: dieselbe Karte, je einmal an verschiedenen Stellen gelesen, zählt einmal', () => {
    const others = [det('Opt', 300, 100), det('Ponder', 300, 250), det('Negate', 450, 100)];
    const weak = (x, y) => det("Champion's Helm", x, y, { score: 0.95 }); // nicht sofort bestätigt
    const frames = [[...others, weak(100, 100)], [...others], 'reset', [weak(500, 300)]];
    expect(counts(run(new SpreadCounter(), frames))["Champion's Helm"]).toBeUndefined();
    expect(counts(run(new SpreadCounter({ deckLimit }), frames))["Champion's Helm"]).toBe(1);
    // nie mehr als erlaubt
    const twice = [[det('Opt', 100, 100), det('Opt', 300, 100), det('Island', 100, 300, { risky: true, layout: 'type' }), det('Island', 300, 300, { risky: true, layout: 'type' })]];
    expect(counts(run(new SpreadCounter({ deckLimit }), [...twice, ...twice]))).toEqual({ Island: 2, Opt: 1 });
  });

  it('Titel in deutlich kleinerer Schrift als die übrigen zählt erst nach zweiter Lesung', () => {
    const base = [det('Opt', 100, 100), det('Ponder', 300, 100), det('Negate', 500, 100)];
    const small = det('Fortitude', 300, 300, { rect: { cx: 300, cy: 300, w: 40, h: TITLE_H * 0.6, angle: 0 } });
    expect(counts(run(new SpreadCounter(), [[...base, small]])).Fortitude).toBeUndefined();
    expect(counts(run(new SpreadCounter(), [[...base, small], [...base, small]])).Fortitude).toBe(1);
  });

  it('zwei gleiche Länder in einer Spalte, andere Titel dazwischen: keine Typzeile', () => {
    // Island, drei Karten, Island (1,3 Kartenbreiten tiefer, leicht schräg
    // versetzt wie auf einer verzerrten Karte): beide zählen
    const col = [det('Island', 100, 100, { risky: true, layout: 'fan' }), det('Opt', 100, 136), det('Ponder', 104, 172), det('Negate', 110, 208), det('Island', 130, 232, { risky: true, layout: 'fan' })];
    expect(counts(run(new SpreadCounter(), [col, col])).Island).toBe(2);
  });

  it('Kartengröße passt nicht zur Auslage (kaputte Abbildung beim Drehen): Bild zählt nicht', () => {
    const base = [det('Opt', 100, 100), det('Ponder', 300, 100), det('Negate', 500, 100)];
    // Tracking meldet 2× Zoom, die Titel im Bild sind aber gleich groß
    // geblieben: Die Karten wären auf dem Tisch halb so groß -> Unsinn
    const feed = (sc, H, frames) => {
      for (const f of frames) {
        const id = sc.lastId++;
        sc.onTrack({ id, refId: id - 1, H });
        sc.onDetections(id, f, null);
      }
      return sc;
    };
    const broken = [base, base, [...base, det('Thoughtseize', 300, 250)]];
    const make = (opts) => run(new SpreadCounter(opts), [base, base]);
    const want = { Opt: 1, Ponder: 1, Negate: 1 };
    expect(counts(feed(make({}), [2, 0, 0, 0, 2, 0, 0, 0, 1], broken))).toEqual(want);
    expect(counts(feed(make({ scaleGuard: 0 }), [2, 0, 0, 0, 2, 0, 0, 0, 1], broken))).not.toEqual(want);
    // Echter Zoom (Titel im Bild doppelt so groß, Abstände auch): zählt weiter
    const zoom = (d) => det(d.name, d.rect.cx * 2, d.rect.cy * 2, { rect: { ...d.rect, cx: d.rect.cx * 2, cy: d.rect.cy * 2, h: TITLE_H * 2, w: 120 } });
    const near = [...base, det('Thoughtseize', 300, 250)].map(zoom);
    expect(counts(feed(feed(make({}), [2, 0, 0, 0, 2, 0, 0, 0, 1], [near]), I, [near]))).toEqual({ ...want, Thoughtseize: 1 });
  });

  it('ungeklärter Tracking-Sprung: seither angelegte bekannte Karten gehen in den bekannten auf', () => {
    const names = ['Opt', 'Ponder', 'Negate', 'Radiate'];
    const sc = run(new SpreadCounter(), [names.map((n, i) => det(n, 100 + i * 125, 100))]);
    const sh = { id: 99, seg: 0 };
    for (const [i, n] of names.entries()) Object.assign(sc.createInstance({ name: n, alias: n, score: 1, conf: 0.96, x: 900 + i * 300, y: 900, unit: 100, theta: 0 }, 0), { shock: 99, hits: 2, confirmed: true });
    expect(counts(sc).Opt).toBe(2);
    sc.settleShock(0, sh);
    expect(counts(sc)).toEqual({ Negate: 1, Opt: 1, Ponder: 1, Radiate: 1 });
    // Gegenprobe: überwiegend neue Namen → echte neue Karten, bleiben
    const sc2 = run(new SpreadCounter(), [names.map((n, i) => det(n, 100 + i * 125, 100))]);
    for (const [i, n] of ['Opt', 'Sol Ring', 'Brainstorm', 'Counterspell', 'Shock'].entries()) Object.assign(sc2.createInstance({ name: n, alias: n, score: 1, conf: 0.96, x: 900 + i * 300, y: 900, unit: 100, theta: 0 }, 0), { shock: 99, hits: 2, confirmed: true });
    sc2.settleShock(0, sh);
    expect(counts(sc2).Opt).toBe(2);
  });
});

describe('SpreadCounter: Härtetests', () => {
  const POOL = ['Duress', 'Shock', 'Fireball', 'Giant Growth', 'Llanowar Elves', 'Birds of Paradise', 'Swords to Plowshares', 'Path to Exile', 'Doom Blade', 'Murder', 'Cancel', 'Negate', 'Divination', 'Preordain', 'Consider', 'Mana Leak', 'Remand', 'Rampant Growth', 'Cultivate', 'Wrath of God', 'Day of Judgment', 'Raise the Alarm', 'Disenchant', 'Naturalize', 'Ancestral Recall', 'Time Walk', 'Mox Pearl', 'Black Lotus', 'Demonic Tutor', 'Vampiric Tutor'];
  const base = { ocrEvery: 6, latency: 6, flush: true };
  const cards12 = grid(NAMES, 4);
  const sweep = loops(snake(cards12, { step: 12 }), 3);
  const exact = (cards, run, seeds) => seeds.filter((seed) => JSON.stringify(counts(run(seed))) === JSON.stringify(expected(cards))).length;
  const seeds = (n) => Array.from({ length: n }, (_, i) => i + 1);

  // 48 Karten: 24 einzeln, 6 doppelt, 12 Länder, durchmischt
  function big() {
    const names = [...POOL.slice(0, 24), ...POOL.slice(24, 30), ...POOL.slice(24, 30), ...Array(4).fill('Forest'), ...Array(4).fill('Island'), ...Array(4).fill('Mountain')];
    const r = rng(42);
    for (let i = names.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      [names[i], names[j]] = [names[j], names[i]];
    }
    return grid(names, 8);
  }
  // Schlange, auf direktem Weg zurück zum Start, dann noch einmal
  function closing(cards, o) {
    const p = snake(cards, o);
    const a = p[p.length - 1], b = p[0];
    const at = (P) => { const M = matInv(P); return [(M[0] * 320 + M[1] * 180 + M[2]) / (M[6] * 320 + M[7] * 180 + M[8]), (M[3] * 320 + M[4] * 180 + M[5]) / (M[6] * 320 + M[7] * 180 + M[8])]; };
    const [x0, y0] = at(a), [x1, y1] = at(b);
    const n = Math.round(Math.hypot(x1 - x0, y1 - y0) / (o.step || 25));
    const s = Math.hypot(a[0], a[3]), th = Math.atan2(a[3], a[0]);
    const c = Math.cos(th) * s, si = Math.sin(th) * s;
    const back = [];
    for (let i = 1; i < n; i++) {
      const x = x0 + ((x1 - x0) * i) / n, y = y0 + ((y1 - y0) * i) / n;
      back.push([c, -si, 320 - (c * x - si * y), si, c, 180 - (si * x + c * y), 0, 0, 1]);
    }
    return [...p, ...back, ...p];
  }

  it('große Auslage (48 Karten) mit Rückweg zum Start und Skip-Regionen', () => {
    // 19/20 → 20/20
    const c = big();
    const path = closing(c, { step: 12, scale: 2.0, rowStep: 60 });
    expect(exact(c, (seed) => simulate(c, path, { ...base, seed, walk: 3, skip: true }), seeds(8))).toBeGreaterThanOrEqual(7);
  });

  it('Tracking springt in Drehung und Zoom (keine Bewegung der Bildmitte)', () => {
    for (const H of [glitchH(0.3), glitchH(0, 1.3), glitchH(-0.18, 0.85, 40, -20)])
      expect(exact(cards12, (seed) => simulate(cards12, sweep, { ...base, seed, glitches: [{ at: 150 + seed * 7, H }] }), seeds(6))).toBe(6);
  });

  it('Zoomen, gekippte Kamera, dichte Auslage, Nahaufnahme', () => {
    const zoom = loops(snake(cards12, { step: 10, rowStep: 50, zoom: (i) => 1.3 + 2.2 * (0.5 - 0.5 * Math.cos(i / 25)) }), 3);
    expect(exact(cards12, (seed) => simulate(cards12, zoom, { ...base, seed, walk: 2 }), seeds(5))).toBe(5);
    const tilt = loops(snake(cards12, { step: 12, tilt: (i) => [0.0005 * Math.sin(i / 30), 0.0004 * Math.cos(i / 45)] }), 3);
    expect(exact(cards12, (seed) => simulate(cards12, tilt, { ...base, seed, walk: 2, persp: 1 }), seeds(5))).toBe(5);
    const dense = grid(['Sol Ring', 'Sol Ring', 'Opt', 'Island', 'Island', 'Island', 'Ponder', 'Brainstorm', 'Opt', 'Counterspell', 'Duress', 'Shock'], 4, 1.0);
    const dp = loops(snake(dense, { step: 12, scale: 2.0, rowStep: 50 }), 3);
    expect(exact(dense, (seed) => simulate(dense, dp, { ...base, seed, walk: 3 }), seeds(5))).toBe(5);
    const close = loops(snake(cards12, { step: 8, scale: 4.0, rowStep: 35 }), 2);
    expect(exact(cards12, (seed) => simulate(cards12, close, { ...base, seed, walk: 2 }), seeds(5))).toBe(5);
  });

  it('Lesefehler: falsche Namen, "Mountain" statt "Mountain Goat", doppelte Boxen', () => {
    // 0/20 → 20/20
    const c = grid([...NAMES.slice(0, 11), 'Mountain Goat'], 4);
    const p = loops(snake(c, { step: 12 }), 3);
    const opts = { ...base, walk: 2, misread: 0.04, misreadNames: POOL, confuse: { from: 'Mountain Goat', to: 'Mountain', p: 0.15 }, dupBox: 0.05 };
    expect(exact(c, (seed) => simulate(c, p, { ...opts, seed }), seeds(8))).toBe(8);
  });

  it('gedrehte Karten (±15°, 90°, 180°) zusammen mit Skip-Regionen', () => {
    const run = (seed) => {
      const r = rng(seed * 5);
      const c = grid(NAMES, 4).map((k, i) => ({ ...k, a: i === 5 ? Math.PI : i === 9 ? Math.PI / 2 : (r() - 0.5) * 0.5 }));
      return [c, simulate(c, loops(snake(c, { step: 12 }), 3), { ...base, seed, walk: 2, skip: true })];
    };
    for (const seed of seeds(6)) {
      const [c, sc] = run(seed);
      expect(counts(sc)).toEqual(expected(c));
    }
  });

  it('Länderreihen: Tracking verhakt sich um genau eine Karte', () => {
    // 0/20 → 20/20 (ein Sprung); 0/20 → 15/20 (wiederholte Sprünge)
    const rows = grid([...Array(4).fill('Forest'), ...Array(4).fill('Island'), ...Array(4).fill('Mountain')], 4, 1.1);
    const p = loops(snake(rows, { step: 12, scale: 2.4, rowStep: 50 }), 4);
    expect(exact(rows, (seed) => simulate(rows, p, { ...base, seed, walk: 1, glitches: [{ at: 150 + seed * 5, H: glitchH(0, 1, 264, 0) }] }), seeds(6))).toBe(6);
    const many = (seed) => {
      const r = rng(seed * 13);
      const glitches = [];
      for (let at = 80; at < p.length; at += 120 + Math.floor(r() * 80)) glitches.push({ at, H: glitchH(0, 1, (r() < 0.5 ? -1 : 1) * 264, 0) });
      return simulate(rows, p, { ...base, seed, walk: 1, glitches });
    };
    expect(exact(rows, many, seeds(10))).toBeGreaterThanOrEqual(6);
  });

  it('Kartennamen im Regeltext und in der Typzeile legen keine Karte an', () => {
    // "Flash" im Regeltext, "Forest" in der Typzeile einer Forest, "Island" im
    // Erinnerungstext: gefährdet und ohne Lage-Nachweis. Gefährdete Titel
    // (Länder) haben nur in 60 % der Lesungen einen Nachweis.
    const names = ["Teferi's Wavecaster", 'Forest', 'Sol Ring', 'Forest', 'Lord of Atlantis', 'Island', 'Child of Night', 'Counterspell', 'Island', 'Opt', 'Forest', 'Ponder'];
    const c = grid(names, 4);
    const textNames = { "Teferi's Wavecaster": 'Flash', Forest: 'Forest', 'Lord of Atlantis': 'Island', 'Child of Night': 'Lifelink', Island: 'Island' };
    const opts = { ...base, walk: 2, risky: ['Forest', 'Island', 'Flash', 'Lifelink'], layoutProb: 0.6, textNames };
    const p = loops(snake(c, { step: 12 }), 3);
    expect(exact(c, (seed) => simulate(c, p, { ...opts, seed }), seeds(8))).toBe(8);
  });

  it('Name am Ende der eigenen Typzeile ("Basic Land — Forest") zählt nicht als weitere Karte', () => {
    // Das Echo hat einen gefälschten Nachweis (der Titel der Karte darunter
    // sieht wie seine Typzeile aus) und wird auch ohne den Titel im Bild
    // gelesen; normaler Rahmen und Vollbild-Land. 0/20 → 17/20 bzw. 18/20
    const names = ['Forest', 'Sol Ring', 'Island', 'Forest', 'Opt', 'Forest', 'Island', 'Ponder', 'Counterspell', 'Island', 'Forest', 'Shock'];
    const c = grid(names, 4);
    const opts = { ...base, walk: 2, risky: ['Forest', 'Island'], layoutProb: 0.6, echoNames: ['Forest', 'Island'] };
    const p = loops(snake(c, { step: 12 }), 3);
    for (const echoAt of [[0.5, 0.72], [0.68, 1.29]])
      expect(exact(c, (seed) => simulate(c, p, { ...opts, seed, echoAt }), seeds(20))).toBeGreaterThanOrEqual(16);
    // Dicht an dicht: Die schräg anliegende gleiche Karte ist kein Echo
    // (ohne Echos weiter 20/20); mit Echos 0/20 → 15/20 bzw. 17/20
    const dense = grid(['Forest', 'Forest', 'Island', 'Island', 'Sol Ring', 'Forest', 'Forest', 'Island', 'Opt', 'Ponder', 'Forest', 'Island'], 4, 1.0);
    const dp = loops(snake(dense, { step: 12, scale: 2.0, rowStep: 50 }), 3);
    const d0 = { ...base, walk: 3, risky: ['Forest', 'Island'], layoutProb: 0.6 };
    expect(exact(dense, (seed) => simulate(dense, dp, { ...d0, seed }), seeds(20))).toBe(20);
    for (const echoAt of [[0.5, 0.72], [0.68, 1.29]])
      expect(exact(dense, (seed) => simulate(dense, dp, { ...d0, seed, echoNames: ['Forest', 'Island'], echoAt }), seeds(20))).toBeGreaterThanOrEqual(14);
  });

  it('Tracking verknüpft unzusammenhängende Bilder (Videoschleife, 180°): neues Segment statt Versatz', () => {
    const flip = matMul(glitchH(Math.PI, 1, 0, 0), glitchPersp(0.0004, -0.0006));
    const back = [...sweep, ...sweep];
    for (const H of [flip, glitchH(Math.PI * 0.75, 1.1, 30, 10), glitchPersp(0.0015, 0)])
      expect(exact(cards12, (seed) => simulate(cards12, back, { ...base, seed, walk: 1, glitches: [{ at: sweep.length, H }] }), seeds(6))).toBe(6);
  });

  it('gefährdete Namen ohne Lage-Nachweis allein zählen nicht', () => {
    const c = grid(['Forest', 'Island', 'Sol Ring'], 3);
    const sc = simulate(c, loops(snake(c, { step: 12 }), 2), { ...base, risky: ['Forest', 'Island'], layoutProb: 0 });
    expect(counts(sc)).toEqual({ 'Sol Ring': 1 });
  });
});

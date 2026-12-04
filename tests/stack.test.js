import { describe, it, expect } from 'vitest';
import { StackCounter } from '../src/lib/stack.js';

// Simuliert OCR-Frames alle 200 ms. events: Liste von [name|null, motion]
function run(events, opts) {
  const s = new StackCounter(opts);
  const counted = [];
  let t = 0;
  for (const [name, motion = 0] of events) {
    t += 200;
    s.onMotion(motion, t);
    const c = s.onFrame(t, name ? { name } : null);
    if (c) counted.push(c);
  }
  return counted;
}

const rep = (n, item) => Array.from({ length: n }, () => item);

describe('StackCounter', () => {
  it('zählt eine liegen bleibende Karte nur einmal', () => {
    expect(run(rep(20, ['Lightning Bolt']))).toEqual(['Lightning Bolt']);
  });

  it('einzelne OCR-Aussetzer ohne Bewegung zählen nicht doppelt', () => {
    const ev = [...rep(4, ['Sol Ring']), [null], [null], ...rep(4, ['Sol Ring']), [null], ...rep(3, ['Sol Ring'])];
    expect(run(ev)).toEqual(['Sol Ring']);
  });

  it('zwei gleiche Karten hintereinander zählen als 2', () => {
    const ev = [
      ...rep(4, ['Lightning Bolt']),
      [null, 40], [null, 35], // Hand nimmt Karte weg
      ...rep(4, ['Lightning Bolt']),
    ];
    expect(run(ev)).toEqual(['Lightning Bolt', 'Lightning Bolt']);
  });

  it('verschiedene Karten werden sofort gezählt', () => {
    const ev = [...rep(3, ['Counterspell']), ...rep(3, ['Brainstorm']), ...rep(3, ['Ponder'])];
    expect(run(ev)).toEqual(['Counterspell', 'Brainstorm', 'Ponder']);
  });

  it('ein einzelner Fehl-Lesung zählt nicht', () => {
    const ev = [...rep(3, ['Counterspell']), ['Countervailing Winds'], ...rep(3, ['Counterspell'])];
    expect(run(ev)).toEqual(['Counterspell']);
  });

  it('Wackeln des Handys (kompensiert, kleine Restbewegung) zählt nicht doppelt', () => {
    const ev = [...rep(3, ['Ponder']), ['Ponder', 6], [null, 8], ['Ponder', 5], ...rep(3, ['Ponder'])];
    expect(run(ev)).toEqual(['Ponder']);
  });

  it('gleiche Karte darunter: Wegziehen ohne Verschwinden des Titels zählt', () => {
    // Die obere Karte wird weggezogen, die identische darunter ist sofort sichtbar
    const ev = [...rep(4, ['Lightning Bolt']), ['Lightning Bolt', 30], ['Lightning Bolt', 25], ['Lightning Bolt', 2], ...rep(3, ['Lightning Bolt'])];
    expect(run(ev)).toEqual(['Lightning Bolt', 'Lightning Bolt']);
  });

  it('Lesungen während der Bewegung zählen nicht als Bestätigung', () => {
    const ev = [...rep(4, ['Opt']), ['Opt', 30], ['Opt', 30], ['Opt', 30]];
    expect(run(ev)).toEqual(['Opt']);
  });

  it('drei gleiche Karten mit Wechseln dazwischen', () => {
    const swap = [[null, 30], [null, 30]];
    const ev = [...rep(3, ['Opt']), ...swap, ...rep(3, ['Opt']), ...swap, ...rep(3, ['Opt'])];
    expect(run(ev)).toEqual(['Opt', 'Opt', 'Opt']);
  });
});

describe('StackCounter – Robustheit', () => {
  const at = (cx, cy = 100, h = 40) => ({ cx, cy, w: 300, h, angle: 0 });

  it('ein einzelner mittlerer Ausschlag beim Liegen löst keinen Wechsel aus', () => {
    const ev = [...rep(4, ['Ponder']), ['Ponder', 18], ...rep(5, ['Ponder'])];
    expect(run(ev)).toEqual(['Ponder']);
  });

  it('Lesungen einer weggezogenen Karte an wechselnden Stellen bestätigen nicht', () => {
    const s = new StackCounter();
    const out = [];
    const step = (t, name, rect, motion = 0) => {
      s.onMotion(motion, t);
      const c = s.onFrame(t, name ? { name, rect } : null);
      if (c) out.push(c);
    };
    step(200, 'Opt', at(200));
    step(400, 'Opt', at(202)); // gezählt
    step(600, null, null, 40); // Wechsel beginnt
    // Kamera liefert ruhige Einzelbilder, die Karte rutscht aber weiter
    step(800, 'Opt', at(300));
    step(1000, 'Opt', at(420));
    step(1200, 'Opt', at(540));
    expect(out).toEqual(['Opt']);
  });

  it('Bewegung, die vor dem Eintreffen der Zählung gemessen wurde, zählt als Wechsel', () => {
    const s = new StackCounter();
    // Bewegungsmessungen kommen schneller an als die OCR-Ergebnisse
    s.onMotion(1, 200);
    s.onFrame(200, { name: 'Opt' });
    s.onMotion(40, 600); // Karte wird schon weggezogen ...
    s.onMotion(35, 800);
    expect(s.onFrame(400, { name: 'Opt' })).toBe('Opt'); // ... bevor die Zählung eintrifft
    expect(s.status.state).toBe('ready-again');
    s.onMotion(1, 1000);
    s.onMotion(1, 1200);
    expect(s.onFrame(1000, { name: 'Opt' })).toBe(null);
    expect(s.onFrame(1200, { name: 'Opt' })).toBe('Opt');
  });

  it('ohne kompensierte Messung (Tracking verloren) löst Rohbewegung keinen Wechsel aus', () => {
    const s = new StackCounter();
    let n = 0;
    for (let t = 200; t <= 3000; t += 200) {
      s.onMotion(null, t, 40); // starkes Rohsignal, aber keine Homographie
      if (s.onFrame(t, { name: 'Opt' })) n++;
    }
    expect(n).toBe(1);
  });
});

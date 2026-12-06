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

// Härtetests: Bilder alle 200 ms; je Bild [Name|null, {rect, res, raw, blurry}]
describe('StackCounter – Härtetests', () => {
  const at = (cx, cy = 100, h = 40) => ({ cx, cy, w: 300, h, angle: 0 });
  function play(events, opts) {
    const s = new StackCounter(opts);
    const out = [];
    let t = 0;
    for (const [name, m = {}] of events) {
      t += 200;
      const res = 'res' in m ? m.res : 0;
      s.onMotion(res, t, m.raw ?? res ?? 0, !!m.blurry);
      const c = s.onFrame(t, name ? { name, rect: m.rect ?? at(200), weak: !!m.weak } : null);
      if (c) out.push(c);
    }
    return out;
  }

  it('gefährdeter Name ohne Lage-Nachweis (Regeltext, Nahaufnahme) zählt nicht', () => {
    // "Flash" aus dem Regeltext der Karte darunter, danach die Forest mit Typzeile
    const weak = { weak: true };
    const ev = [...rep(4, ['Flash', weak]), [null, { res: 30 }], [null, { res: 30 }], ...rep(2, ['Forest', weak]), ...rep(3, ['Forest'])];
    expect(play(ev)).toEqual(['Forest']);
  });

  it('gezählt, während die Karte noch rutscht: Nachschwingen und eine leere Lesung sind kein Wechsel', () => {
    // aus einem E2E-Lauf: Restbewegung 13 und 11,5 nach der Zählung, dazu ein Bild ohne Titel
    const ev = [...rep(3, ['Island']), [null, { res: 40 }], ['Flaring Pain', { res: 40 }], ['Flaring Pain', { res: 40 }], ['Flaring Pain', { res: 13 }], [null, { res: 11.5 }], [null, { res: 11 }], [null, { res: 4 }], ...rep(4, ['Flaring Pain'])];
    expect(play(ev)).toEqual(['Island', 'Flaring Pain']);
    // Ein deutlicher Tausch gegen eine gleiche Karte zählt auch beim Nachschwingen
    const swap = [...rep(3, ['Island']), [null, { res: 40 }], ['Flaring Pain', { res: 40 }], ['Flaring Pain', { res: 40 }], [null, { res: 45 }], [null, { res: 50 }], [null, { res: 2 }], ...rep(4, ['Flaring Pain'])];
    expect(play(swap)).toEqual(['Island', 'Flaring Pain', 'Flaring Pain']);
  });

  it('Wackeln nach dem Liegen und eine einzelne verpasste Lesung sind kein Wechsel', () => {
    // Zeitverlauf aus einem E2E-Lauf (OCR alle 200–400 ms): [t, Restbewegung, Lesung]
    // (undefined: keine OCR-Lesung zu dieser Bewegungsmessung, null: kein Titel)
    const tl = [[33030, 1.5, 'Island'], [33630, 41.7, null], [33830, 17.5, 'Flaring Pain'], [34030, 30.1], [34230, 20.7, 'Flaring Pain'], [34430, 12.0, 'Flaring Pain'], [34630, 1.7, 'Flaring Pain'], [34830, 11.5], [35030, 4.9, null], [35230, 2.5, 'Flaring Pain'], [35430, 1.4], [35630, 1.3, 'Flaring Pain'], [36030, 0.8, 'Flaring Pain'], [36230, 1.0, 'Flaring Pain']];
    const s = new StackCounter();
    const out = [];
    for (const t of [31000, 31400, 31800, 32200]) {
      s.onMotion(1, t);
      s.onFrame(t, { name: 'Island', rect: at(200) });
    }
    for (const [t, res, read] of tl) {
      s.onMotion(res, t);
      if (read !== undefined) {
        const c = s.onFrame(t, read ? { name: read, rect: at(200) } : null);
        if (c) out.push(c);
      }
    }
    expect(out).toEqual(['Flaring Pain']);
  });

  it('langsame OCR (ein Ergebnis alle 2,2 s): ruhige Karte zählt, wandernde nicht', () => {
    const slow = (reads) => {
      const s = new StackCounter();
      const out = [];
      reads.forEach(([name, cx], i) => {
        const t = 6400 + i * 2200;
        s.onMotion(1, t);
        const c = s.onFrame(t, name ? { name, rect: at(cx) } : null);
        if (c) out.push(c);
      });
      return out;
    };
    expect(slow([['Counterspell', 218], ['Counterspell', 216], ['Counterspell', 217]])).toEqual(['Counterspell']);
    expect(slow([['Counterspell', 120], ['Counterspell', 260], ['Counterspell', 400]])).toEqual([]);
  });

  it('Lesungen ohne Nachweis halten die gezählte Karte fest (kein Wechsel durch Abwesenheit)', () => {
    const ev = [...rep(3, ['Forest']), ...rep(6, ['Forest', { weak: true, res: 12 }]), ...rep(3, ['Forest'])];
    expect(play(ev)).toEqual(['Forest']);
  });

  it('Fehllesung A–B–A ohne Wechsel: B zählt nicht, A nicht doppelt', () => {
    const ev = [...rep(4, ['Counterspell']), ['Counterspell Ward'], ['Counterspell Ward'], ...rep(4, ['Counterspell'])];
    expect(play(ev)).toEqual(['Counterspell']);
  });

  it('echter Wechsel A → B → A (mit Bewegung) zählt dreimal', () => {
    const swap = [[null, { res: 30 }], [null, { res: 30 }]];
    const ev = [...rep(3, ['Opt']), ...swap, ...rep(3, ['Ponder']), ...swap, ...rep(3, ['Opt'])];
    expect(play(ev)).toEqual(['Opt', 'Ponder', 'Opt']);
  });

  it('Unschärfe: Tracking weg, starke Rohbewegung, Titel fehlt nur in verwackelten Bildern', () => {
    const shake = rep(3, [null, { res: null, raw: 40, blurry: true }]);
    const ev = [...rep(4, ['Sol Ring']), ...shake, ...rep(4, ['Sol Ring']), ...shake, ...rep(4, ['Sol Ring'])];
    expect(play(ev)).toEqual(['Sol Ring']);
  });

  it('Hand nimmt die Karte (Tracking weg, Bild ohne Titel scharf): zählt erneut', () => {
    const hand = [[null, { res: null, raw: 40 }], [null, { res: null, raw: 35 }], [null, { res: null, raw: 2 }]];
    expect(play([...rep(4, ['Sol Ring']), ...hand, ...rep(4, ['Sol Ring'])])).toEqual(['Sol Ring', 'Sol Ring']);
  });

  it('Karte geradegerückt (ein starker Ausschlag, Titel bleibt an seiner Stelle): zählt nicht', () => {
    const ev = [...rep(4, ['Ponder']), ['Ponder', { res: 35 }], ...rep(5, ['Ponder', { rect: at(206, 102) }])];
    expect(play(ev)).toEqual(['Ponder']);
  });

  it('Geraderücken mit zwei mittleren Ausschlägen (Werte aus einem E2E-Lauf) zählt nicht; langsames Wegziehen zählt', () => {
    const nudge = [...rep(4, ['Worship']), ['Worship', { res: 23.3 }], ['Worship', { res: 14.7 }], ...rep(5, ['Worship', { rect: at(198, 101) }])];
    expect(play(nudge)).toEqual(['Worship']);
    // gleiche Karte darunter, langsam weggezogen: drei mittlere Ausschläge
    const slow = [...rep(4, ['Worship']), ['Worship', { res: 18 }], ['Worship', { res: 20 }], ['Worship', { res: 17 }], [null, { res: 3 }], ...rep(4, ['Worship'])];
    expect(play(slow)).toEqual(['Worship', 'Worship']);
  });

  it('gleiche Karte darunter, schnell weggezogen (ein Ausschlag), darunter liegt sie versetzt: zählt', () => {
    const ev = [...rep(4, ['Ponder']), ['Ponder', { res: 35 }], ...rep(4, ['Ponder', { rect: at(300, 120) }])];
    expect(play(ev)).toEqual(['Ponder', 'Ponder']);
  });

  it('weggezogene Karte wird nach der nächsten noch einmal gelesen: zählt nicht erneut', () => {
    const swap = [[null, { res: 30 }], [null, { res: 30 }]];
    // Opt wird zur Seite gezogen, Ponder liegt oben; Opt rutscht kurz wieder in den Rahmen
    const ev = [...rep(3, ['Opt']), ...swap, ...rep(3, ['Ponder']), ...rep(4, ['Opt', { rect: at(320, 140) }]), ...rep(2, ['Ponder'])];
    expect(play(ev)).toEqual(['Opt', 'Ponder']);
  });

  it('bisherige Fälle bleiben: gleiche Karte darunter (anhaltendes Wegziehen), sanfter Wechsel', () => {
    const under = [...rep(4, ['Lightning Bolt']), ['Lightning Bolt', { res: 30 }], ['Lightning Bolt', { res: 25 }], ['Lightning Bolt', { res: 2 }], ...rep(3, ['Lightning Bolt'])];
    expect(play(under)).toEqual(['Lightning Bolt', 'Lightning Bolt']);
    const smooth = [...rep(3, ['Counterspell']), ...rep(3, ['Brainstorm']), ...rep(3, ['Ponder'])];
    expect(play(smooth)).toEqual(['Counterspell', 'Brainstorm', 'Ponder']);
  });
});

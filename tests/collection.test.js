import { describe, it, expect } from 'vitest';
import { Collection, toMoxfield, deckLimitFor, capCounts } from '../src/lib/collection.js';

class MemStorage {
  constructor() { this.m = new Map(); }
  getItem(k) { return this.m.get(k) ?? null; }
  setItem(k, v) { this.m.set(k, v); }
}

describe('Collection', () => {
  it('zählt, exportiert im Moxfield-Format und persistiert', () => {
    const s = new MemStorage();
    const c = new Collection(s);
    c.add('Lightning Bolt');
    c.add('Counterspell');
    c.add('Lightning Bolt');
    c.add('Fire // Ice');
    expect(c.toMoxfield()).toBe('1 Counterspell\n1 Fire // Ice\n2 Lightning Bolt');
    expect(c.total).toBe(4);
    expect(c.distinct).toBe(3);
    const c2 = new Collection(s);
    expect(c2.toMoxfield()).toBe(c.toMoxfield());
  });

  it('Rückgängig, Umbenennen, Setzen', () => {
    const c = new Collection();
    c.add('A');
    c.add('B', 2);
    c.undo();
    expect(c.toMoxfield()).toBe('1 A');
    c.rename('A', 'C');
    c.set('C', 4);
    expect(c.toMoxfield()).toBe('4 C');
    c.set('C', 0);
    expect(c.toMoxfield()).toBe('');
  });

  it('Live-Ebene (Ausbreiten-Modus) wird addiert und übernommen', () => {
    const c = new Collection();
    c.add('A', 2);
    c.setLayer(new Map([['A', 1], ['B', 2]]));
    expect(c.toMoxfield()).toBe('3 A\n2 B');
    c.setLayer(new Map([['A', 1], ['B', 3]]));
    expect(c.total).toBe(6);
    c.add('B', -1); // manuelle Korrektur während des Scans
    expect(c.get('B')).toBe(2);
    c.rename('A', 'C');
    expect(c.toMoxfield()).toBe('2 B\n3 C');
    c.commitLayer();
    expect(c.toMoxfield()).toBe('2 B\n3 C');
    expect(c.layer.size).toBe(0);
  });

  it('toMoxfield ignoriert Nullen', () => {
    expect(toMoxfield([{ name: 'X', count: 0 }, { name: 'Y', count: 3 }])).toBe('3 Y');
  });
});

describe('Collection – Sammeländerungen', () => {
  it('mehrere Einträge löschen ist ein Rückgängig-Schritt', () => {
    const c = new Collection();
    c.add('A', 2);
    c.add('B');
    c.add('C', 3);
    let saves = 0;
    c.onChange(() => saves++);
    const done = c.remove(['A', 'C']);
    expect(saves).toBe(1);
    expect(done).toEqual([{ name: 'A', delta: -2 }, { name: 'C', delta: -3 }]);
    expect(c.toMoxfield()).toBe('1 B');
    const u = c.undo();
    expect(u.group).toHaveLength(2);
    expect(c.toMoxfield()).toBe('2 A\n1 B\n3 C');
    c.undo(); // davor: C +3
    expect(c.toMoxfield()).toBe('2 A\n1 B');
  });

  it('Anzahl mehrerer Einträge ändern, nicht unter 0', () => {
    const c = new Collection();
    c.add('A', 1);
    c.add('B', 3);
    c.applyBatch([{ name: 'A', delta: -1 }, { name: 'B', delta: -1 }]);
    expect(c.toMoxfield()).toBe('2 B');
    c.applyBatch([{ name: 'A', delta: -1 }, { name: 'B', delta: 1 }]);
    expect(c.toMoxfield()).toBe('3 B');
    c.undo();
    c.undo();
    expect(c.toMoxfield()).toBe('1 A\n3 B');
  });

  it('Löschen während eines laufenden Ausbreiten-Scans', () => {
    const c = new Collection();
    c.add('A', 1);
    c.setLayer(new Map([['A', 2], ['B', 1]]));
    c.remove(['A', 'B']);
    expect(c.total).toBe(0);
    c.undo();
    expect(c.toMoxfield()).toBe('3 A\n1 B');
  });

  it('Umbenennen entfernt den alten Namen auch aus Sammelschritten', () => {
    const c = new Collection();
    c.add('A');
    c.add('B');
    c.applyBatch([{ name: 'A', delta: 1 }, { name: 'B', delta: 1 }]);
    c.rename('A', 'Z');
    const u = c.undo();
    expect(u.group).toEqual([{ name: 'B', delta: 1 }]);
    expect(c.toMoxfield()).toBe('1 B\n2 Z');
  });
});

describe('Commander-Modus', () => {
  const multi = { Island: 0, 'Relentless Rats': 0, 'Seven Dwarves': 7 };

  it('Höchstzahl je Karte: Standardländer und Ausnahmen laut Kartendaten', () => {
    const limit = deckLimitFor(multi);
    expect(limit('Sol Ring')).toBe(1);
    expect(limit('Island')).toBe(Infinity);
    expect(limit('Relentless Rats')).toBe(Infinity);
    expect(limit('Seven Dwarves')).toBe(7);
    // ohne Kartendaten: Standardländer
    expect(deckLimitFor()('Snow-Covered Mountain')).toBe(Infinity);
    expect(deckLimitFor()('Mountain Goat')).toBe(1);
  });

  it('Live-Zählung wird gekappt, auch gegen den festen Teil der Liste', () => {
    const limit = deckLimitFor(multi);
    const live = new Map([['Sol Ring', 2], ['Island', 7], ['Seven Dwarves', 9], ['Opt', 1], ['Ponder', 1]]);
    const base = (n) => (n === 'Opt' ? 1 : 0);
    expect([...capCounts(live, limit, base)]).toEqual([['Sol Ring', 1], ['Island', 7], ['Seven Dwarves', 7], ['Ponder', 1]]);
    expect(capCounts(live, null)).toBe(live);
  });
});

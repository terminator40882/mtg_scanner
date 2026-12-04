import { describe, it, expect } from 'vitest';
import { Collection, toMoxfield } from '../src/lib/collection.js';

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

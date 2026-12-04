import { describe, it, expect } from 'vitest';
import { Selection } from '../src/lib/selection.js';

const keys = ['A', 'B', 'C', 'D', 'E', 'F'];
const sel = () => new Selection(keys);

describe('Selection – Maus', () => {
  it('Klick wählt nur diesen Eintrag', () => {
    const s = sel();
    s.click('B');
    s.click('D');
    expect(s.values).toEqual(['D']);
  });

  it('Strg+Klick fügt hinzu und entfernt wieder', () => {
    const s = sel();
    s.click('B');
    s.click('D', { ctrl: true });
    s.click('F', { ctrl: true });
    expect(s.values).toEqual(['B', 'D', 'F']);
    s.click('D', { ctrl: true });
    expect(s.values).toEqual(['B', 'F']);
  });

  it('Shift+Klick wählt den Bereich vom Anker (in beide Richtungen)', () => {
    const s = sel();
    s.click('C');
    s.click('E', { shift: true });
    expect(s.values).toEqual(['C', 'D', 'E']);
    // Anker bleibt C: Shift+Klick nach oben ersetzt den Bereich
    s.click('A', { shift: true });
    expect(s.values).toEqual(['A', 'B', 'C']);
  });

  it('Strg+Shift+Klick fügt einen Bereich zur Auswahl hinzu', () => {
    const s = sel();
    s.click('A');
    s.click('D', { ctrl: true }); // Anker -> D
    s.click('F', { ctrl: true, shift: true });
    expect(s.values).toEqual(['A', 'D', 'E', 'F']);
  });

  it('Shift+Klick ohne Anker wählt nur den Eintrag', () => {
    const s = sel();
    s.click('C', { shift: true });
    expect(s.values).toEqual(['C']);
    s.click('E', { shift: true });
    expect(s.values).toEqual(['C', 'D', 'E']);
  });

  it('alles auswählen / abwählen', () => {
    const s = sel();
    s.selectAll();
    expect(s.size).toBe(6);
    s.toggleAll();
    expect(s.active).toBe(false);
    s.click('B');
    s.toggleAll();
    expect(s.size).toBe(6);
  });
});

describe('Selection – Touch', () => {
  it('langes Drücken startet die Auswahl, Tippen schaltet um', () => {
    const s = sel();
    s.longPress('B');
    expect(s.values).toEqual(['B']);
    s.toggle('D');
    s.toggle('B');
    expect(s.values).toEqual(['D']);
  });

  it('zweites langes Drücken wählt den Bereich dazu (wie Shift)', () => {
    const s = sel();
    s.longPress('B');
    s.longPress('E');
    expect(s.values).toEqual(['B', 'C', 'D', 'E']);
    s.toggle('F');
    s.longPress('A'); // Anker ist jetzt F
    expect(s.values).toEqual(['A', 'B', 'C', 'D', 'E', 'F']);
  });
});

describe('Selection – Tastatur', () => {
  it('Pfeiltasten mit Shift erweitern, mit Strg nur Fokus, Leertaste schaltet um', () => {
    const s = sel();
    s.move(1); // A
    s.move(1, { shift: true });
    s.move(1, { shift: true });
    expect(s.values).toEqual(['A', 'B', 'C']);
    s.move(1, { ctrl: true });
    s.move(1, { ctrl: true }); // Fokus E, Auswahl unverändert
    expect(s.lead).toBe('E');
    expect(s.values).toEqual(['A', 'B', 'C']);
    s.toggleLead();
    expect(s.values).toEqual(['A', 'B', 'C', 'E']);
    s.move(Infinity, { shift: true, ctrl: true }); // Bereich E..F dazu
    expect(s.values).toEqual(['A', 'B', 'C', 'E', 'F']);
    s.move(-Infinity);
    expect(s.values).toEqual(['A']);
  });
});

describe('Selection – Tastatur ohne Fokus', () => {
  it('Pos1/Ende und Pfeile beginnen am richtigen Ende', () => {
    const s = sel();
    s.move(-Infinity);
    expect(s.values).toEqual(['A']);
    s.setKeys(['B', 'C']); // Fokus A verschwindet
    s.move(-1);
    expect(s.values).toEqual(['C']);
    s.setKeys(['B']);
    s.move(Infinity);
    expect(s.values).toEqual(['B']);
  });
});

describe('Selection – Änderungen der Liste', () => {
  it('verschwundene Einträge fallen aus der Auswahl, Reihenfolge folgt der Liste', () => {
    const s = sel();
    s.click('B');
    s.click('E', { shift: true });
    let events = 0;
    s.onChange(() => events++);
    s.setKeys(['E', 'D', 'B', 'A', 'F']);
    expect(s.values).toEqual(['E', 'D', 'B']);
    expect(events).toBe(1);
    s.setKeys(['A', 'F']);
    expect(s.active).toBe(false);
    expect(s.anchor).toBe(null);
  });
});

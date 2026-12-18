import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { TypeLineFilter, typeLineRead, typeWordsForCard } from '../src/lib/typeline.js';
import { CardMatcher } from '../src/lib/matcher.js';
import { typeLineBelow, sameLineBefore, sameLineBoxesBefore, predecessorKind, typeLineFragments } from '../src/lib/titles.js';

const SUB = ['goblin', 'warrior', 'human', 'wizard', 'elf', 'druid', 'bird', 'golem', 'forest', 'aura', 'equipment', 'god', 'yeti', 'wolf', 'sliver', 'devil'];
const f = new TypeLineFilter({ sub: SUB });

describe('TypeLineFilter', () => {
  it('erkennt Typzeilen, auch mit OCR-Fehlern', () => {
    for (const l of [
      'Creature — Bird', 'Creature - Goblin', 'Creature—Goblin', 'Creature-Goblin', 'Creature Goblin',
      'Legendary Creature — Human Wizard', 'Basic Land — Forest', 'Instant', 'Sorcery', 'Kindred Instant — Elf',
      'Creatur — Goblin', 'Enchantment — Aura', 'Artifact — Equipment', 'Legendary Enchantment Creature — God',
      'Snow Creature — Yeti', 'Creature — Gblin Wrrior', '— Goblin Warrior', 'Summon Goblin', 'Enchant Creature',
    ]) expect(f.classify(l), l).not.toBe(null);
  });

  it('Token-Typzeilen sind als Token markiert', () => {
    expect(f.classify('Token Creature — Goblin')).toEqual({ token: true });
    expect(f.classify('Token Artifact — Treasure')).toEqual({ token: true });
    expect(f.classify('Creature — Goblin')).toEqual({ token: false });
  });

  it('echte Kartennamen sind keine Typzeilen', () => {
    for (const n of [
      'Creature Bond', 'Artifact Ward', 'Artifact Blast', 'Land Grant', 'Sand Golem', 'Lone Wolf',
      'Enchantment Alteration', 'Forest', 'Plains', 'Goblin Guide', 'Snow-Covered Forest', 'Goblin King',
      'Llanowar Elves', 'Lightning Bolt', 'Fire // Ice',
    ]) expect(f.classify(n), n).toBe(null);
  });

  it('Karten, die wie Typzeilen heißen, bleiben erkennbar', () => {
    const m = new CardMatcher([['Snow Devil'], ['Power Artifact'], ['Lightning Bolt']]);
    const g = new TypeLineFilter({ sub: [...SUB, 'power'] });
    expect(typeLineRead(g, m, 'Snow Devil')).toBe(null); // exakt
    expect(typeLineRead(g, m, 'Power Artifcat')).toBe(null); // nah dran
    expect(typeLineRead(g, m, 'Snow Creature — Devil')).not.toBe(null);
  });
});

describe('am Gedankenstrich geteilte Typzeile ("Basic Land" | "— Island")', () => {
  const m = new CardMatcher([['Island'], ['Forest'], ["Urza's Mine"], ['Lightning Bolt']]);
  const g = new TypeLineFilter({ sub: [...SUB, 'island', 'urzas', 'mine'] });
  it('ein Stück mit führendem Strich ist nie ein Titel, auch wenn der Rest ein Kartenname ist', () => {
    for (const t of ['— Island', '-Island', '– Forest', "— Urza's Mine", '一 Island']) expect(typeLineRead(g, m, t), t).not.toBe(null);
  });
  it('der Titel selbst bleibt ein Kartenname', () => {
    for (const t of ['Island', 'Forest', "Urza's Mine"]) expect(typeLineRead(g, m, t), t).toBe(null);
  });
  it('Namen aus lauter Untertypen können Typzeilen-Enden sein', () => {
    expect(g.isSubtypeName('Island')).toBe(true);
    expect(g.isSubtypeName("Urza's Mine")).toBe(true);
    expect(g.isSubtypeName('Lightning Bolt')).toBe(false);
    expect(g.isSubtypeName('Goblin Guide')).toBe(false);
  });
  it('das vordere Stück ist eine Typzeile', () => {
    for (const t of ['Basic Land —', 'Basic Land -', 'Basic Land', 'Land —', 'Basic Snow Land —']) expect(g.classify(t), t).not.toBe(null);
  });
});

// Island-Karte in Bildkoordinaten: Titelhöhe h = 10, Karte 110 breit, Titel
// links oben; die Typzeile ca. 8 Titelhöhen tiefer, von der Detektion am
// Strich geteilt
function islandCard(x0, y0, { flip = false } = {}) {
  const box = (cx, cy, w) => {
    if (!flip) return { cx: x0 + cx, cy: y0 + cy, w, h: 10, angle: 0 };
    // Karte auf dem Kopf: um die Kartenmitte (55, 75) gedreht
    return { cx: x0 + 110 - cx, cy: y0 + 150 - cy, w, h: 10, angle: Math.PI };
  };
  return {
    title: box(8 + 15, 8, 30), // "Island"
    typeLeft: box(8 + 25, 88, 50), // "Basic Land"
    typeRight: box(8 + 50 + 12 + 15, 88, 30), // "— Island" bzw. "Island"
  };
}

describe('sameLineBefore', () => {
  it('findet "Basic Land" vor dem "Island" der Typzeile', () => {
    const c = islandCard(0, 0);
    const boxes = [c.title, c.typeLeft, c.typeRight];
    expect(sameLineBefore(boxes, c.typeRight)).toBe(1);
    expect(sameLineBefore(boxes, c.title)).toBe(-1);
  });
  it('Karte auf dem Kopf: in Leserichtung (Winkel + π)', () => {
    const c = islandCard(0, 0, { flip: true });
    const boxes = [c.title, c.typeLeft, c.typeRight];
    expect(sameLineBefore(boxes, c.typeRight)).toBe(1);
    expect(sameLineBefore(boxes, c.typeLeft)).toBe(-1);
  });
  it('Zeilen anderer Höhe, darüber oder weit weg zählen nicht', () => {
    const r = { cx: 100, cy: 100, w: 30, h: 10, angle: 0 };
    expect(sameLineBefore([r, { cx: 60, cy: 100, w: 30, h: 25, angle: 0 }], r)).toBe(-1);
    expect(sameLineBefore([r, { cx: 60, cy: 112, w: 30, h: 10, angle: 0 }], r)).toBe(-1);
    expect(sameLineBefore([r, { cx: -60, cy: 100, w: 30, h: 10, angle: 0 }], r)).toBe(-1); // weiter als eine Kartenbreite
    expect(sameLineBefore([r, { cx: 140, cy: 100, w: 30, h: 10, angle: 0 }], r)).toBe(-1); // dahinter
  });
  it('Full-Art-Land: "Basic Land" und "Island" durch ein Manasymbol weit getrennt', () => {
    const island = { cx: 95, cy: 140, w: 30, h: 10, angle: 0 };
    const drop = { cx: 60, cy: 140, w: 12, h: 12, angle: 0 }; // Symbol als Müll-Box
    const basic = { cx: 22, cy: 140, w: 40, h: 10, angle: 0 };
    expect(sameLineBoxesBefore([basic, drop, island], island)).toEqual([1, 0]);
    expect(predecessorKind(['other', 'type'])).toBe('type');
  });
  it('predecessorKind: ein Kartenname davor beendet die Suche', () => {
    expect(predecessorKind(['name', 'type'])).toBe('name');
    expect(predecessorKind(['other'])).toBe('other');
    expect(predecessorKind([])).toBe(null);
  });
});

describe('typeLineFragments', () => {
  const det = (name, rect, pred = null) => ({ name, rect, pred });
  it('"Island" hinter einer Typzeile wird verworfen, der Titel bleibt', () => {
    const c = islandCard(0, 0);
    const drop = typeLineFragments([det('Island', c.title), det('Island', c.typeRight, 'type')]);
    expect([...drop]).toEqual([1]);
  });
  it('ohne lesbares Stück davor: gleicher Titel darüber, Stück weit eingerückt', () => {
    for (const flip of [false, true]) {
      const c = islandCard(0, 0, { flip });
      expect([...typeLineFragments([det('Island', c.title), det('Island', c.typeRight, 'other')])], `flip=${flip}`).toEqual([1]);
      expect([...typeLineFragments([det('Island', c.title), det('Island', c.typeRight)])], `flip=${flip}`).toEqual([1]);
    }
  });
  it('aufgefächerte Islands (bündige Titel, 8 Titelhöhen Abstand) bleiben', () => {
    const a = { cx: 23, cy: 8, w: 30, h: 10, angle: 0 };
    const b = { ...a, cy: 88 };
    const c = { ...a, cy: 168 };
    expect(typeLineFragments([det('Island', a), det('Island', b), det('Island', c)]).size).toBe(0);
  });
  it('zwei Islands nebeneinander in einer Reihe bleiben', () => {
    const a = islandCard(0, 0), b = islandCard(125, 0);
    const dets = [det('Island', a.title), det('Island', b.title, 'name')];
    expect(typeLineFragments(dets).size).toBe(0);
  });
  it('Titel einer Nachbarkarte davor verhindert das Verwerfen', () => {
    const c = islandCard(0, 0);
    expect(typeLineFragments([det('Island', c.title), det('Island', c.typeRight, 'name')]).size).toBe(0);
  });
  it('Island unter einer anderen Karte (nächste Reihe) bleibt', () => {
    const a = islandCard(0, 0), b = islandCard(0, 170);
    expect(typeLineFragments([det('Island', a.title), det('Island', b.title)]).size).toBe(0);
  });
});

describe('typeWordsForCard', () => {
  it('sammelt Untertypen aller Seiten', () => {
    expect(typeWordsForCard({ type_line: 'Legendary Creature — Human Wizard' }).sub.sort()).toEqual(['human', 'wizard']);
    const dfc = { type_line: 'Creature — Human Werewolf // Creature — Werewolf', card_faces: [{ type_line: 'Creature — Human Werewolf' }, { type_line: 'Creature — Werewolf' }] };
    expect(typeWordsForCard(dfc).sub.sort()).toEqual(['human', 'werewolf']);
    expect(typeWordsForCard({ type_line: 'Token Creature — Goblin' })).toEqual({ pre: ['token', 'creature'], sub: ['goblin'] });
    expect(typeWordsForCard({ type_line: 'Instant' }).sub).toEqual([]);
  });
});

describe('typeLineBelow', () => {
  const title = { cx: 100, cy: 50, w: 80, h: 10, angle: 0 };
  it('Typzeile unter dem Titel derselben Karte', () => {
    expect(typeLineBelow(title, { cx: 90, cy: 135, w: 90, h: 9, angle: 0 })).toBe(true);
  });
  it('Karte auf dem Kopf: Typzeile liegt im Bild darüber', () => {
    const flipped = { ...title, angle: Math.PI };
    expect(typeLineBelow(flipped, { cx: 110, cy: -35, w: 90, h: 9, angle: 0 })).toBe(true);
    expect(typeLineBelow(flipped, { cx: 90, cy: 135, w: 90, h: 9, angle: 0 })).toBe(false);
  });
  it('Typzeile einer Nachbarkarte zählt nicht', () => {
    expect(typeLineBelow(title, { cx: 100 + 120, cy: 135, w: 90, h: 9, angle: 0 })).toBe(false); // daneben
    expect(typeLineBelow(title, { cx: 100, cy: 50 - 70, w: 90, h: 9, angle: 0 })).toBe(false); // Karte darüber
    expect(typeLineBelow(title, { cx: 100, cy: 50 + 240, w: 90, h: 9, angle: 0 })).toBe(false); // Karte darunter
  });
});

describe('Unterstriche in Namen (Un-Karten)', () => {
  const m = new CardMatcher([['_____ Goblin'], ['_____'], ['_____ Bird Gets the Worm'], ['Goblin Guide']]);
  it('"Goblin" (z. B. Token) ist nicht "_____ Goblin"', () => {
    expect(m.match('Goblin')?.accepted || false).toBe(false);
  });
  it('die Karten selbst bleiben erkennbar', () => {
    expect(m.match('_____ Goblin').name).toBe('_____ Goblin');
    expect(m.match('Bird Gets the Worm').name).toBe('_____ Bird Gets the Worm');
  });
  it('Unterstrich-Müll trifft "_____" nicht', () => {
    expect(m.match('____')).toBe(null);
  });
});

// Mit den echten Kartendaten (lokal nach `npm run prepare-assets`, im CI immer)
const CARDS = 'public/data/cards.json';
describe.skipIf(!existsSync(CARDS))('mit echten Kartendaten', () => {
  const data = existsSync(CARDS) ? JSON.parse(readFileSync(CARDS, 'utf8')) : { cards: [], typeWords: {} };
  const matcher = new CardMatcher(data.cards);
  const filter = new TypeLineFilter(data.typeWords);

  it('typische Typzeilen werden nie als Karte erkannt', () => {
    const sub = (data.typeWords.sub || []).filter((_, i) => i % 5 === 0);
    const sup = ['', 'Legendary ', 'Basic ', 'Snow ', 'Token ', 'Artifact ', 'Kindred '];
    const types = ['Creature', 'Artifact', 'Enchantment', 'Land', 'Instant', 'Sorcery', 'Planeswalker', 'Battle'];
    const bad = [];
    for (const s of sup) for (const t of types) for (const w of [null, ...sub]) for (const sep of [' — ', ' - ', ' ']) {
      const line = w ? `${s}${t}${sep}${w[0].toUpperCase()}${w.slice(1)}` : `${s}${t}`;
      if (typeLineRead(filter, matcher, line)) continue;
      const r = matcher.match(line);
      // Ausnahme: echte Karten, die selbst wie eine Typzeile heißen ("Battle Sliver")
      if (r?.accepted && !filter.classify(r.alias)) bad.push(`${line} -> ${r.name}`);
    }
    expect(bad).toEqual([]);
  }, 120000);

  it('hinteres Stück der Typzeile von Ländern, die wie ihr Untertyp heißen, ist kein Name', () => {
    const bad = [];
    // ("Wastes" hat keinen Untertyp und taucht deshalb nie so auf)
    for (const n of ['Island', 'Plains', 'Swamp', 'Mountain', 'Forest', 'Desert', "Urza's Mine", "Urza's Tower", "Urza's Power Plant"])
      for (const t of [`— ${n}`, `- ${n}`, `-${n}`]) if (!typeLineRead(filter, matcher, t)) bad.push(t);
    expect(bad).toEqual([]);
  });

  it('Länder, die wie ihr Untertyp heißen, lösen die Prüfung der Typzeile aus', () => {
    for (const n of ['Island', 'Snow-Covered Island', 'Desert', "Urza's Mine", "Urza's Tower", "Urza's Power-Plant"]) expect(filter.isSubtypeName(n), n).toBe(n !== 'Snow-Covered Island');
  });

  it('jeder Kartenname bleibt als Name erkennbar', () => {
    const bad = [];
    for (const e of data.cards) for (const n of new Set(e)) if (typeLineRead(filter, matcher, n)) bad.push(n);
    expect(bad).toEqual([]);
  }, 120000);
});

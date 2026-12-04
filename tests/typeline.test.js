import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { TypeLineFilter, typeLineRead, typeWordsForCard } from '../src/lib/typeline.js';
import { CardMatcher } from '../src/lib/matcher.js';
import { typeLineBelow } from '../src/lib/titles.js';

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

  it('jeder Kartenname bleibt als Name erkennbar', () => {
    const bad = [];
    for (const e of data.cards) for (const n of new Set(e)) if (typeLineRead(filter, matcher, n)) bad.push(n);
    expect(bad).toEqual([]);
  }, 120000);
});

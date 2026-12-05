import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { CardMatcher, normalize, similarity } from '../src/lib/matcher.js';

const SMALL = [
  ['Lightning Bolt'],
  ['Lightning Helix'],
  ['Counterspell'],
  ['Fling'],
  ['Flash'],
  ['Opt'],
  ['Fog'],
  ['Fire // Ice', 'Fire', 'Ice'],
  ['Delver of Secrets', 'Delver of Secrets', 'Insectile Aberration'],
  ['Jötun Grunt'],
  ['Aether Vial'],
  ['Æther Vial'],
  ["Urza's Saga"],
  ['Llanowar Elves'],
  ['Sol Ring'],
  ['Swords to Plowshares'],
];

describe('normalize', () => {
  it('entfernt Akzente, Satzzeichen und Groß-/Kleinschreibung', () => {
    expect(normalize('Jötun Grunt')).toBe('jotun grunt');
    expect(normalize("Urza’s Saga")).toBe('urzas saga');
    expect(normalize('Æther  Vial!')).toBe('aether vial');
  });
});

describe('CardMatcher (kleine Liste)', () => {
  const m = new CardMatcher(SMALL);

  it('findet exakte Namen', () => {
    expect(m.match('Lightning Bolt').name).toBe('Lightning Bolt');
  });

  it('toleriert typische OCR-Fehler', () => {
    for (const [ocr, want] of [
      ['Lightnlng Bo1t', 'Lightning Bolt'],
      ['LightningBolt', 'Lightning Bolt'],
      ['Counterspel', 'Counterspell'],
      ['Llanowar EIves', 'Llanowar Elves'],
      ['Swords to Plowshares }', 'Swords to Plowshares'],
      ['Sol Ring 1', 'Sol Ring'],
      ['Urzas Saga', "Urza's Saga"],
    ]) {
      const r = m.match(ocr);
      expect(r?.accepted, ocr).toBe(true);
      expect(r.name).toBe(want);
    }
  });

  it('bildet Rückseiten und Split-Hälften auf den Moxfield-Namen ab', () => {
    expect(m.match('Insectile Aberration').name).toBe('Delver of Secrets');
    // Format aus build-cards.mjs: [Vorderseite, Rückseite]; beide Titel zählen
    const dfc = new CardMatcher([['Valakut Awakening', 'Valakut Stoneforge']]);
    expect(dfc.match('Valakut Awakening')?.name).toBe('Valakut Awakening');
    expect(dfc.match('Valakut Stoneforge')?.name).toBe('Valakut Awakening');
    expect(m.match('Fire').name).toBe('Fire // Ice');
    expect(m.match('Ice').name).toBe('Fire // Ice');
  });

  it('lehnt ähnliche, aber falsche kurze Wörter ab', () => {
    const r = m.match('Flying');
    expect(r?.accepted ?? false).toBe(false);
    expect(m.match('Creature — Elf Druid')?.accepted ?? false).toBe(false);
    expect(m.match('xx')).toBeNull();
    // Flavor-/Regeltext mit abgeschnittenen Wörtern darf keine kurze Karte ergeben
    expect(m.match('fog Suu')?.accepted ?? false).toBe(false);
    expect(m.match('o Opt')?.accepted ?? false).toBe(false);
  });

  it('Suche für Autovervollständigung', () => {
    expect(m.search('light')[0]).toMatch(/^Lightning/);
  });
});

const CARDS = new URL('../public/data/cards.json', import.meta.url);
describe.skipIf(!existsSync(CARDS))('CardMatcher (volle Datenbank)', () => {
  let m;
  beforeAll(() => {
    m = new CardMatcher(JSON.parse(readFileSync(CARDS, 'utf8')).cards);
  });

  it('erkennt verrauschte Namen in der vollen Liste', () => {
    for (const [ocr, want] of [
      ['Lightning Bo1t', 'Lightning Bolt'],
      ['Thoughtseize', 'Thoughtseize'],
      ['Brainstorrn', 'Brainstorm'],
      ['Counterspel1', 'Counterspell'],
      ['Swords to Plovvshares', 'Swords to Plowshares'],
      ['Bonecrusher Giant', 'Bonecrusher Giant'],
      ['Insectile Aberration', 'Delver of Secrets'],
    ]) {
      const r = m.match(ocr);
      expect(r?.accepted, `${ocr} -> ${JSON.stringify(r)}`).toBe(true);
      expect(r.name).toBe(want);
    }
  });

  it('Typzeilen und Schlüsselwörter werden nicht als Karte erkannt', () => {
    for (const t of ['Creature — Human Wizard', 'Instant', 'Legendary Creature — Giant', 'Flying', 'Trample']) {
      expect(m.match(t)?.accepted ?? false, t).toBe(false);
    }
  });

  it('ist schnell genug', () => {
    const t0 = performance.now();
    for (let i = 0; i < 50; i++) m.match('Lightnimg Bo1t');
    expect((performance.now() - t0) / 50).toBeLessThan(20);
  });
});

describe('similarity', () => {
  it('ist 1 für gleiche Strings', () => expect(similarity('abc', 'abc')).toBe(1));
});

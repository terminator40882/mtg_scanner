import { describe, it, expect } from 'vitest';
import { deckLimit } from '../scripts/build-cards.mjs';

describe('build-cards: deckLimit', () => {
  it('Standardländer und "any number"-Karten beliebig, "up to seven" begrenzt, sonst 1', () => {
    expect(deckLimit({ type_line: 'Basic Land — Island' })).toBe(0);
    expect(deckLimit({ type_line: 'Basic Snow Land — Mountain' })).toBe(0);
    expect(deckLimit({ type_line: 'Land — Island Swamp', oracle_text: '({T}: Add {U} or {B}.)' })).toBe(1);
    expect(deckLimit({ type_line: 'Creature — Rat', oracle_text: 'A deck can have any number of cards named Relentless Rats.' })).toBe(0);
    expect(deckLimit({ type_line: 'Legendary Creature — Dwarf', oracle_text: 'A deck can have up to seven cards named Seven Dwarves.' })).toBe(7);
    expect(deckLimit({ type_line: 'Artifact', oracle_text: '{T}: Add {C}{C}.' })).toBe(1);
  });
});

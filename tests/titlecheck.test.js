import { describe, it, expect } from 'vitest';
import { CardMatcher, isKeywordCost } from '../src/lib/matcher.js';
import { plausibleRead, judgeTitles } from '../src/lib/titlecheck.js';
import { titleLayout, sameLineNeighbor, selectTitleCandidates } from '../src/lib/titles.js';

const matcher = new CardMatcher([
  ['Forest'],
  ['Island'],
  ['Mountain'],
  ['Mountain Goat'],
  ['Flash'],
  ['Worship'],
  ['Sol Ring'],
  ['Lightning Bolt'],
  ['Flaring Pain'],
  ['Pain // Suffering', 'Pain', 'Suffering'],
  ["Teferi's Wavecaster"],
  ['Leap'],
  ['Abrade'],
  ['Fortitude'],
  ['Fungal Fortitude'],
  ['Blaster Mage'],
  ['Dualcaster Mage'],
]);
const RISKY = new Set(['forest', 'island', 'mountain', 'flash', 'worship', 'pain', 'lightning bolt', 'leap']);

// Box mit linker Kante x, Grundlinie (Mitte) y, Höhe h
const box = (x, y, w, h = 20, angle = 0) => ({ cx: x + w / 2, cy: y, w, h, angle });
// Gelesener Kandidat wie im OCR-Worker
const item = (boxes, bi, text) => {
  const m = matcher.match(text);
  return { bi, m: m?.accepted ? m : null, r: { text, conf: 0.95 }, flipped: false, text };
};
const judge = (boxes, reads, typeLineIdx = new Set()) =>
  judgeTitles(boxes, reads.map(([bi, text]) => item(boxes, bi, text)), { matcher, risky: RISKY, typeLineIdx });

describe('plausibleRead', () => {
  it('Zuschreibungen, Kosten und Satzende sind keine Titel', () => {
    expect(plausibleRead('—Jace Beleren', 'Jace Beleren')).toBe(false);
    expect(plausibleRead('- Urza', 'Urza')).toBe(false);
    expect(plausibleRead('Flashback {R}', 'Flashback')).toBe(false);
    expect(plausibleRead('an Island.)', 'Island')).toBe(false);
    expect(plausibleRead('Forest.', 'Forest')).toBe(false);
  });

  it('echte Titel bleiben, auch mit Satzzeichen im Namen', () => {
    expect(plausibleRead('Forest', 'Forest')).toBe(true);
    expect(plausibleRead("Teferi's Wavecaster", "Teferi's Wavecaster")).toBe(true);
    expect(plausibleRead('Kaboom!', 'Kaboom!')).toBe(true);
    expect(plausibleRead('Mr. Orfeo.', 'Mr. Orfeo.')).toBe(true);
  });
});

describe('isKeywordCost', () => {
  it('Schlüsselwort mit Kosten oder Zahl ist Regeltext', () => {
    for (const t of ['Flashback {R}', 'Equip 2', 'Crew 3', 'Ward 2', 'Kicker {1}{G}', 'Cycling {2}', 'Ninjutsu {1}{U}']) expect(isKeywordCost(t)).toBe(true);
  });
  it('Kartennamen sind es nicht', () => {
    for (const t of ['Flash', 'Lightning Bolt', 'Equipoise', 'Crew Captain', 'Ward of Bones']) expect(isKeywordCost(t)).toBe(false);
  });
});

describe('Matcher: Funktionswörter am Rand', () => {
  it('"a Forest" und "Mountain or" sind keine sicheren Treffer mehr', () => {
    expect(matcher.match('a Forest')?.accepted).toBeFalsy();
    expect(matcher.match('an Island')?.accepted).toBeFalsy();
    expect(matcher.match('Mountain or')?.accepted).toBeFalsy();
  });
  it('kurze OCR-Reste am Rand werden weiter ignoriert', () => {
    expect(matcher.match('Ib Forest')).toMatchObject({ name: 'Forest', accepted: true });
    expect(matcher.match('Mountain Gx')).toMatchObject({ name: 'Mountain', accepted: true });
  });
});

describe('Matcher: abgeschnittene Titel', () => {
  it('Ende eines längeren Namens, mitten im Wort begonnen: kein Treffer für den kürzeren', () => {
    expect(matcher.match('al Fortitude')?.accepted).toBeFalsy();
    expect(matcher.match('Icaster Mage')?.accepted).toBeFalsy();
    expect(matcher.match('Fortitude')).toMatchObject({ name: 'Fortitude', accepted: true });
    expect(matcher.match('Fungal Fortitude')).toMatchObject({ name: 'Fungal Fortitude', accepted: true });
    expect(matcher.match('Blastor Mage')).toMatchObject({ name: 'Blaster Mage', accepted: true });
  });
});

describe('selectTitleCandidates', () => {
  it('Saga: Text direkt unter dem Titel in kleinerer Schrift, Titel bleibt Kandidat', () => {
    // Titel h30, 12 px darunter Erinnerungstext h25; Regeltext-Zeilen mit
    // gleich großen Nachbarn bleiben draußen
    const boxes = [box(100, 100, 180, 30), box(100, 142, 160, 25), box(100, 400, 200, 24), box(100, 426, 200, 24)];
    const c = selectTitleCandidates(boxes);
    expect(c).toContain(0);
    expect(c).not.toContain(2);
    expect(c).not.toContain(3);
  });
});

describe('titleLayout', () => {
  it('Typzeile darunter, dazwischen das Bild: Nachweis "type"', () => {
    const boxes = [box(40, 100, 80), box(40, 280, 200)];
    expect(titleLayout(boxes, 0)).toBe('type');
  });

  it('Zeile im Regeltext: weitere Textzeilen dazwischen, kein Nachweis', () => {
    // "Flash" als Regeltext-Zeile, darunter weitere Zeilen und die Fußzeile
    const boxes = [box(40, 300, 60, 18), box(40, 322, 300, 18), box(40, 344, 280, 18), box(40, 366, 200, 18), box(40, 460, 120, 18)];
    expect(titleLayout(boxes, 0)).toBe(null);
  });

  it('Fleck im Bild, der den Titel nur am Rand streift, stört nicht', () => {
    const boxes = [box(40, 100, 120), box(156, 250, 40, 15), box(40, 340, 200)];
    expect(titleLayout(boxes, 0)).toBe('type');
  });

  it('kurzer Titel mit ungenauem Winkel: Winkel der langen Zeilen gilt', () => {
    // "Fire" um 0,16 rad schief erkannt, Typzeile und Regeltext gerade
    const boxes = [box(40, 100, 36, 20, 0.16), box(40, 240, 60, 20), box(40, 268, 220, 20), box(40, 292, 200, 20)];
    expect(titleLayout(boxes, 0)).toBe('type');
  });

  it('Fächer: Titel erben den Nachweis vom untersten Titel mit Typzeile', () => {
    const boxes = [box(40, 100, 90), box(40, 160, 70), box(40, 220, 100), box(40, 400, 200)];
    const proven = new Set();
    expect(titleLayout(boxes, 1, [0, 1, 2], proven)).toBe(null);
    expect(titleLayout(boxes, 2, [0, 1, 2], proven)).toBe('type');
    proven.add(2);
    expect(titleLayout(boxes, 1, [0, 1, 2], proven)).toBe('fan');
  });
});

describe('titleLayout: geschindelte Spalte', () => {
  it('sicherer Name 4 h darunter, linksbündig: Nachweis "fan", auch ohne Typzeile im Bild', () => {
    // "Leap" (gefährdet), darunter "Abrade"; die unterste Karte der Spalte liegt außerhalb
    const boxes = [box(40, 100, 40), box(40, 180, 60)];
    expect(judge(boxes, [[0, 'Leap'], [1, 'Abrade']]).find((d) => d.name === 'Leap')).toMatchObject({ layout: 'fan' });
  });
  it('gefährdeter Name darunter ohne Nachweis, oder Zeilen zu dicht: kein Nachweis', () => {
    expect(judge([box(40, 100, 40), box(40, 180, 60)], [[0, 'Leap'], [1, 'Island']]).find((d) => d.name === 'Leap').layout).toBe(null);
    expect(judge([box(40, 100, 40), box(40, 140, 60)], [[0, 'Leap'], [1, 'Abrade']]).find((d) => d.name === 'Leap').layout).toBe(null);
  });
});

describe('sameLineNeighbor', () => {
  it('findet Text links auf derselben Zeile, aber kein Manasymbol', () => {
    const boxes = [box(40, 280, 120), box(170, 280, 70), box(20, 100, 18)];
    expect(sameLineNeighbor(boxes, 1, -1)).toBe(0);
    expect(sameLineNeighbor(boxes, 0, -1)).toBe(-1);
    expect(sameLineNeighbor([box(40, 100, 18), box(66, 100, 80)], 1, -1)).toBe(-1);
  });
});

describe('judgeTitles', () => {
  it('Forest mit Typzeile darunter: gefährdet, mit Nachweis', () => {
    const boxes = [box(40, 100, 80), box(40, 280, 200)];
    expect(judge(boxes, [[0, 'Forest']])).toEqual([expect.objectContaining({ name: 'Forest', risky: true, layout: 'type' })]);
  });

  it('Ende der Typzeile "Basic Land — | Forest" ist kein Titel', () => {
    const boxes = [box(40, 100, 80), box(40, 280, 120), box(170, 280, 70), box(40, 420, 120)];
    const got = judge(boxes, [[0, 'Forest'], [2, 'Forest']], new Set([1]));
    expect(got).toHaveLength(1);
    expect(got[0].rect.cy).toBe(100);
  });

  it('Vollbild-Land: "Forest" am Ende der Typzeile tief unter dem Titel ist kein zweiter Titel', () => {
    // Titel; 9 h tiefer und 7 h weiter rechts "Forest" (Typzeile, deren Anfang
    // nicht gelesen wurde); darunter der Titel der nächsten Karte
    const boxes = [box(40, 100, 80), box(180, 280, 80), box(40, 420, 200)];
    expect(judge(boxes, [[0, 'Forest'], [1, 'Forest']]).map((d) => d.rect.cy)).toEqual([100]);
  });

  it('gleiche Länder aufgefächert oder schräg anliegend bleiben alle Titel', () => {
    const fan = [box(40, 100, 80), box(40, 160, 80), box(40, 220, 80), box(40, 400, 200)];
    expect(judge(fan, [[0, 'Forest'], [1, 'Forest'], [2, 'Forest']])).toHaveLength(3);
    // schräg anliegend: eine Kartenbreite (11 h) rechts, 13 h tiefer
    const diag = [box(40, 100, 80), box(260, 360, 80), box(40, 280, 200), box(260, 540, 200)];
    expect(judge(diag, [[0, 'Forest'], [1, 'Forest']])).toHaveLength(2);
    // Kette: Echo der oberen Karte, darunter schräg die nächste Forest
    const chain = [box(40, 100, 80), box(180, 280, 80), box(260, 400, 80), box(40, 420, 200), box(260, 580, 200)];
    expect(judge(chain, [[0, 'Forest'], [1, 'Forest'], [2, 'Forest']]).map((d) => d.rect.cy)).toEqual([100, 400]);
  });

  it('zerteilter Titel "Flaring" | "Pain" wird zusammengesetzt', () => {
    const boxes = [box(40, 100, 90), box(136, 100, 50), box(40, 280, 200)];
    const got = judge(boxes, [[0, 'Flaring'], [1, 'Pain']]);
    expect(got).toEqual([expect.objectContaining({ name: 'Flaring Pain', risky: false, layout: 'type' })]);
    expect(got[0].rect.w).toBeCloseTo(146, 0);
  });

  it('"Flash" im Regeltext: gefährdet, ohne Nachweis', () => {
    const boxes = [box(40, 100, 180), box(40, 280, 220), box(40, 320, 60, 20), box(40, 344, 300), box(40, 368, 280), box(40, 470, 120)];
    const got = judge(boxes, [[0, "Teferi's Wavecaster"], [2, 'Flash']]);
    expect(got.find((d) => d.name === "Teferi's Wavecaster")).toMatchObject({ risky: false, layout: 'type' });
    expect(got.find((d) => d.name === 'Flash')).toMatchObject({ risky: true, layout: null });
  });

  it('Fächer: bekannter (übersprungener) Titel darunter gibt den Nachweis weiter', () => {
    // Box 1 liegt in einer Skip-Region und wurde nicht gelesen; die Typzeile
    // der untersten Karte ist verdeckt bzw. außerhalb des Bildes
    const boxes = [box(40, 100, 90), box(40, 160, 70)];
    expect(judge(boxes, [[0, 'Worship']])).toEqual([expect.objectContaining({ layout: null })]);
    const got = judgeTitles(boxes, [item(boxes, 0, 'Worship')], { matcher, risky: RISKY, known: [1] });
    expect(got).toEqual([expect.objectContaining({ name: 'Worship', layout: 'fan' })]);
  });

  it('Fächer aus drei Karten: alle mit Nachweis', () => {
    const boxes = [box(40, 100, 90), box(40, 160, 70), box(40, 220, 100), box(40, 400, 200)];
    const got = judge(boxes, [[0, 'Worship'], [1, 'Sol Ring'], [2, 'Forest']]);
    expect(Object.fromEntries(got.map((d) => [d.name, d.layout]))).toEqual({ Worship: 'fan', 'Sol Ring': 'fan', Forest: 'type' });
  });
});

// Erkennt die Typzeile einer Karte ("Legendary Creature — Goblin Warrior").
// Sie steht wie der Titel frei (Bild darüber, Textkasten darunter) und landet
// deshalb unter den Titel-Kandidaten. Ohne diesen Filter würde z. B.
// "Creature — Bird" unscharf als Karte "Creature Bond" erkannt.
//
// Eine Zeile gilt als Typzeile, wenn
//  (a) alle Wörter Typ-Vokabular sind und mindestens eines ein Kartentyp bzw.
//      Supertyp ist ("Instant", "Creature Goblin", "Basic Land Forest"),
//  (b) vor einem Gedankenstrich nur Kartentypen/Supertypen stehen
//      ("Creature — Gblin Wrrior" mit OCR-Fehlern hinter dem Strich), oder
//  (c) sie mit einem Gedankenstrich beginnt und danach nur Untertypen folgen
//      (abgeschnittenes Stück einer Typzeile).
// Tokens haben "Token" in der Typzeile ("Token Creature — Goblin").

import { normalize, weightedDistance } from './matcher.js';

export const CARD_TYPES = [
  'artifact', 'battle', 'conspiracy', 'creature', 'dungeon', 'enchantment', 'instant', 'kindred',
  'land', 'phenomenon', 'plane', 'planeswalker', 'scheme', 'sorcery', 'tribal', 'vanguard', 'emblem',
];
export const SUPERTYPES = ['basic', 'legendary', 'ongoing', 'snow', 'world', 'host', 'token'];
// Nur auf alten Drucken ("Summon Goblin", "Enchant Creature", "Interrupt")
export const PRINTED_TYPE_WORDS = ['summon', 'interrupt', 'enchant'];

// Gedankenstrich (nicht der Bindestrich in "Snow-Covered"): —, –, 一 oder ein
// Bindestrich mit Leerzeichen auf mindestens einer Seite
const DASH = /\s*[—–一]\s*|\s+-\s*|\s*-\s+/;
const LEADING_DASH = /^\s*(?:[—–一~-])\s*/;

export class TypeLineFilter {
  // typeWords: {sub: [...]} aus cards.json (normalisierte Untertyp-Wörter).
  // Kartentypen/Supertypen sind fest (die Daten enthalten auch Fantasie-Typen
  // von Un-Karten wie "Dragon" oder "Card", die echte Namen blockieren würden).
  constructor(typeWords = {}) {
    this.pre = new Set([...CARD_TYPES, ...SUPERTYPES, ...PRINTED_TYPE_WORDS]);
    this.sub = new Set(typeWords.sub || []);
    this.preList = [...this.pre];
    this.subList = [...this.sub];
  }

  // Wort gegen Vokabular prüfen; OCR-Fehler nur bei langen Wörtern tolerieren,
  // damit kurze echte Wörter ("Ward") nicht zu Typen ("Bard") werden
  find(word, set, list) {
    if (set.has(word)) return word;
    const n = word.length;
    if (n < 6) return null;
    const maxD = n >= 9 ? 2 : 1;
    let best = null;
    let bestD = Infinity;
    for (const v of list) {
      if (Math.abs(v.length - n) > maxD || v.length < 6) continue;
      const d = weightedDistance(word, v);
      if (d <= maxD && d < bestD) {
        best = v;
        bestD = d;
      }
    }
    return best;
  }

  isPre(word) {
    return this.find(word, this.pre, this.preList);
  }

  isSub(word) {
    return this.find(word, this.sub, this.subList);
  }

  // Name aus lauter Untertypen ("Island", "Urza's Mine", "Desert"): kann das
  // hintere Stück einer geteilten Typzeile sein ("Basic Land — Island")
  isSubtypeName(name) {
    const w = normalize(name || '').split(' ').filter((x) => x.length >= 2);
    return w.length > 0 && w.every((x) => this.sub.has(x));
  }

  // Liefert null (keine Typzeile) oder {token: boolean}
  classify(text) {
    if (!text) return null;
    const words = (s) => normalize(s).split(' ').filter((w) => w.length >= 2);

    // (c) abgeschnittene Typzeile: "— Goblin Warrior"
    if (LEADING_DASH.test(text)) {
      const rest = words(text.replace(LEADING_DASH, ''));
      if (rest.length && rest.every((w) => this.isSub(w) || this.isPre(w))) return { token: false };
    }

    // (b) Teil vor dem Gedankenstrich besteht nur aus Typen/Supertypen
    const parts = text.split(DASH);
    if (parts.length >= 2) {
      const before = words(parts[0]);
      if (before.length && before.every((w) => this.isPre(w))) {
        return { token: before.some((w) => this.isPre(w) === 'token') };
      }
    }

    // (a) nur Typ-Vokabular, mindestens ein Kartentyp/Supertyp
    const all = words(text);
    if (!all.length) return null;
    let pre = 0;
    let token = false;
    for (const w of all) {
      const p = this.isPre(w);
      if (p) {
        pre++;
        if (p === 'token') token = true;
      } else if (!this.isSub(w)) return null;
    }
    return pre > 0 ? { token } : null;
  }
}

// Prüft eine OCR-Lesung: Typzeile (dann kein Kartenname) oder nicht.
// Einige echte Karten heißen wie Typzeilen ("Snow Devil", "Power Artifact",
// "Urza, Planeswalker"). Liegt die Lesung sehr nah an so einem Namen, gilt sie
// als dieser Kartenname.
//
// Ein Titel beginnt nie mit einem Gedankenstrich: "— Island" ist das hintere
// Stück einer am Strich geteilten Typzeile ("Basic Land — Island"), auch wenn
// der Rest genau ein Kartenname ist.
export function typeLineRead(filter, matcher, text) {
  if (!filter) return null;
  if (LEADING_DASH.test(text)) {
    const tl = filter.classify(text);
    if (tl) return tl;
  }
  if (matcher.isExact(text)) return null;
  const tl = filter.classify(text);
  if (!tl) return null;
  const m = matcher.match(text);
  if (m?.accepted && m.score >= 0.9 && filter.classify(m.alias)) return null;
  return tl;
}

// Typ-Wörter einer Karte (alle Seiten): vor und nach dem Gedankenstrich
export function typeWordsForCard(card) {
  const pre = new Set();
  const sub = new Set();
  const lines = [card.type_line, ...(card.card_faces || []).map((f) => f.type_line)].filter(Boolean);
  for (const tl of lines) {
    for (const face of tl.split(' // ')) {
      const [left, right = ''] = face.split(/\s+—\s+/);
      for (const w of normalize(left).split(' ')) if (w.length >= 2) pre.add(w);
      for (const w of normalize(right).split(' ')) if (w.length >= 2) sub.add(w);
    }
  }
  return { pre: [...pre], sub: [...sub] };
}

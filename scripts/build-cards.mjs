// Baut public/data/cards.json aus Scryfalls "Oracle Cards"-Bulk-Daten.
//
// Format: { updated, cards: [[ausgabeName, alias1, alias2, ...], ...], typeWords: {sub}, risky, extra, multi }
//  - ausgabeName: so, wie Moxfield die Karte im Plaintext-Export schreibt
//  - aliasse: Namen, die physisch als Titel auf einer Kartenseite gedruckt sind
//  - typeWords.sub: Untertypen (Wörter hinter dem Gedankenstrich der Typzeilen),
//    damit die App Typzeilen nicht für Kartennamen hält (src/lib/typeline.js).
//    Kartentypen/Supertypen sind dort fest hinterlegt. Wörter, die nur auf
//    einer Karte vorkommen, fallen weg (Fantasie-Typen der Un-Karten), außer
//    Land-Untertypen echter Karten ("Land — Urza's Mine"): Deren Typzeile
//    endet auf einen Kartennamen und darf nicht als zweite Karte zählen.
//  - risky: gedruckte Titel, die auch anderswo auf Karten stehen (Schlüsselwort,
//    Typ-Wort, Flavor-Zuschreibung, oder höchstens zwei Wörter, die im Regel-,
//    Flavor- oder Typtext mehrerer anderer Karten vorkommen). Solche Lesungen
//    zählen nur mit Lage-Nachweis (Typzeile darunter oder Fächer).
//  - extra: Vanguard-, Ebenen- und Komplott-Karten. Keine Deck-Karten; nicht im
//    OCR-Abgleich (ihre Namen stehen oft in Zuschreibungen: "—Urza", "—Serra"),
//    aber über die manuelle Eingabe auffindbar.
//  - multi: Karten, die ein Deck öfter als einmal enthalten darf, mit
//    Höchstzahl (0 = beliebig): Standardländer und Karten mit "A deck can
//    have any number of / up to seven cards named …". Für den Commander-Modus
//    (alle anderen Karten höchstens einmal).
//
// Nutzung: node scripts/build-cards.mjs [lokale-datei.jsonl(.gz)]
import { createReadStream, createWriteStream, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createGunzip } from 'node:zlib';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { typeWordsForCard } from '../src/lib/typeline.js';
import { normalize } from '../src/lib/matcher.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'public', 'data', 'cards.json');
const HEADERS = { 'User-Agent': 'mtg-scanner-build/1.0', Accept: 'application/json' };

// Layouts, die keine echten Spielkarten sind
const EXCLUDED_LAYOUTS = new Set(['token', 'double_faced_token', 'emblem', 'art_series', 'front_card']);
// Set-Typen, die es nicht auf Papier gibt bzw. keine Karten sind
const EXCLUDED_SET_TYPES = new Set(['alchemy', 'token', 'memorabilia']);
// Beide Hälften sind auf derselben Kartenseite als Titel gedruckt; Moxfield nutzt den vollen Namen
const SPLIT_LAYOUTS = new Set(['split']);
// Keine Deck-Karten: nur über die manuelle Eingabe
const EXTRA_LAYOUTS = new Set(['vanguard', 'planar', 'scheme']);
// Name kommt in so vielen anderen Karten als Wort vor: gefährdet (ein Wort
// bzw. zwei Wörter; zwei Wörter hintereinander sind seltener Zufall)
const RISKY_TEXT_MIN = 3;
const RISKY_TEXT_MIN2 = 8;
// Zweite Seite liegt auf der Rückseite; Moxfield nutzt den Namen der Vorderseite
const BACK_FACE_LAYOUTS = new Set(['transform', 'modal_dfc', 'reversible_card', 'battle']);
// Zweiter Name ist kein Titel (Abenteuer, Flip, ...): nur Vorderseite indexieren

async function openInput(localPath) {
  if (localPath) {
    const s = createReadStream(localPath);
    return localPath.endsWith('.gz') ? s.pipe(createGunzip()) : s;
  }
  const idx = await (await fetch('https://api.scryfall.com/bulk-data/oracle-cards', { headers: HEADERS })).json();
  const url = idx.jsonl_download_uri || idx.download_uri;
  console.log('Lade', url);
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`Download fehlgeschlagen: ${res.status}`);
  const body = Readable.fromWeb(res.body);
  return url.endsWith('.gz') ? body.pipe(createGunzip()) : body;
}

export function entryForCard(card) {
  if (EXCLUDED_LAYOUTS.has(card.layout)) return null;
  if (EXCLUDED_SET_TYPES.has(card.set_type)) return null;
  if (card.name.startsWith('A-')) return null; // Alchemy-Rebalancing
  const faces = (card.card_faces || []).map((f) => f.name).filter(Boolean);
  if (faces.length < 2) return [card.name];
  if (SPLIT_LAYOUTS.has(card.layout)) return [card.name, ...faces];
  if (BACK_FACE_LAYOUTS.has(card.layout)) return [faces[0], faces[1]];
  return [faces[0]];
}

// Wie oft darf die Karte in ein Deck? 0 = beliebig, sonst Höchstzahl
const NUMBER_WORDS = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
export function deckLimit(card) {
  if (/\bBasic\b/.test((card.type_line || '').split(' — ')[0])) return 0;
  const text = [card.oracle_text || '', ...(card.card_faces || []).map((f) => f.oracle_text || '')].join('\n');
  if (/deck can have any number of cards named/i.test(text)) return 0;
  const m = text.match(/deck can have up to (\w+) cards named/i);
  if (m) return NUMBER_WORDS[m[1].toLowerCase()] || Number(m[1]) || 0;
  return 1;
}

// Texte einer Karte für die Gefährdungs-Prüfung sammeln
function collectText(card, texts, keywords, attributions) {
  for (const k of card.keywords || []) keywords.add(normalize(k));
  const faces = card.card_faces?.length ? card.card_faces : [card];
  for (const f of faces) {
    const flavor = f.flavor_text || card.flavor_text || '';
    // Zuschreibung: "—Urza, to Mishra" -> "urza, to mishra" und "urza"
    for (const m of flavor.matchAll(/(?:^|\n)\s*[—–-]\s*([^\n]+)/g)) {
      attributions.add(normalize(m[1]));
      attributions.add(normalize(m[1].split(',')[0]));
    }
    texts.push([card.name, normalize([f.oracle_text || '', flavor, f.type_line || ''].join(' '))]);
  }
}

// Gedruckte Titel, die auch anderswo auf Karten stehen
export function riskyAliases(cards, texts, keywords, typeWords, attributions) {
  // Wort-1- und -2-Gramme -> Karten, in deren Text sie vorkommen (gekappt)
  const grams = new Map();
  for (const [own, t] of texts) {
    const w = t.split(' ');
    for (let i = 0; i < w.length; i++)
      for (const g of [w[i], i + 1 < w.length ? `${w[i]} ${w[i + 1]}` : null]) {
        if (!g) continue;
        let set = grams.get(g);
        if (!set) grams.set(g, (set = new Set()));
        if (set.size <= RISKY_TEXT_MIN2 + 2) set.add(own);
      }
  }
  const out = new Set();
  for (const entry of cards) {
    const output = entry[0];
    for (const alias of new Set(entry)) {
      if (alias.includes(' // ')) continue; // voller Split-Name steht so nirgends
      const n = normalize(alias);
      const other = [...(grams.get(n) || [])].filter((o) => o !== output && !o.startsWith(`${output} //`) && !output.startsWith(`${o} //`));
      const words = n.split(' ').length;
      const inText = (words === 1 && other.length >= RISKY_TEXT_MIN) || (words === 2 && other.length >= RISKY_TEXT_MIN2);
      if (keywords.has(n) || typeWords.has(n) || attributions.has(n) || inText) out.add(alias);
    }
  }
  return [...out].sort();
}

async function main() {
  const input = await openInput(process.argv[2]);
  const rl = createInterface({ input, crlfDelay: Infinity });
  const byName = new Map();
  const subCount = new Map();
  const extraNames = new Set();
  const texts = []; // [eigener Name, normalisierter Text]
  const keywords = new Set();
  const typeAll = new Set();
  const attributions = new Set();
  const landSub = new Set();
  const multi = {};
  const bump = (m, w) => m.set(w, (m.get(w) || 0) + 1);
  let lines = 0;
  for await (let line of rl) {
    line = line.trim();
    if (line.endsWith(',')) line = line.slice(0, -1);
    if (!line || line === '[' || line === ']') continue;
    lines++;
    const card = JSON.parse(line);
    // Typ-Wörter von allen Karten, auch Tokens (für "Token Creature — Goblin")
    const tw = typeWordsForCard(card);
    tw.sub.forEach((w) => bump(subCount, w));
    collectText(card, texts, keywords, attributions);
    for (const w of [...tw.pre, ...tw.sub]) typeAll.add(w);
    if (!EXCLUDED_SET_TYPES.has(card.set_type) && /\bLand\b/.test(card.type_line || '')) {
      for (const f of (card.type_line || '').split(' // ')) if (/\bLand\b/.test(f.split(/\s+—\s+/)[0])) typeWordsForCard({ type_line: f }).sub.forEach((w) => landSub.add(w));
    }
    const entry = entryForCard(card);
    if (!entry) continue;
    if (EXTRA_LAYOUTS.has(card.layout)) {
      extraNames.add(entry[0]);
      continue;
    }
    const limit = deckLimit(card);
    if (limit !== 1) multi[entry[0]] = limit;
    const prev = byName.get(entry[0]);
    byName.set(entry[0], prev ? [...new Set([...prev, ...entry])] : entry);
  }
  const cards = [...byName.values()].sort((a, b) => a[0].localeCompare(b[0]));
  // gleichnamige Deck-Karte (z. B. "Sliver Queen") bleibt im Abgleich
  const extra = [...extraNames].filter((n) => !byName.has(n)).sort();
  const risky = riskyAliases(cards, texts, keywords, typeAll, attributions);
  mkdirSync(dirname(OUT), { recursive: true });
  // Einzelfälle (Un-Karten mit Fantasie-Typen) weglassen
  const frequent = (m) => [...m].filter(([w, c]) => c >= 2 || landSub.has(w)).map(([w]) => w).sort();
  const typeWords = { sub: frequent(subCount) };
  writeFileSync(OUT, JSON.stringify({ updated: new Date().toISOString(), cards, typeWords, risky, extra, multi }));
  console.log(
    `${lines} Oracle-Einträge gelesen, ${cards.length} Karten, ${typeWords.sub.length} Untertyp-Wörter, ${risky.length} gefährdete Titel, ${extra.length} Zusatzkarten, ${Object.keys(multi).length} Mehrfach-Karten nach ${OUT} geschrieben`,
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

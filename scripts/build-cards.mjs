// Baut public/data/cards.json aus Scryfalls "Oracle Cards"-Bulk-Daten.
//
// Format: { updated, cards: [[ausgabeName, alias1, alias2, ...], ...], typeWords: {sub} }
//  - ausgabeName: so, wie Moxfield die Karte im Plaintext-Export schreibt
//  - aliasse: Namen, die physisch als Titel auf einer Kartenseite gedruckt sind
//  - typeWords.sub: Untertypen (Wörter hinter dem Gedankenstrich der Typzeilen),
//    damit die App Typzeilen nicht für Kartennamen hält (src/lib/typeline.js).
//    Kartentypen/Supertypen sind dort fest hinterlegt. Wörter, die nur auf
//    einer Karte vorkommen, fallen weg (Fantasie-Typen der Un-Karten), außer
//    Land-Untertypen echter Karten ("Land — Urza's Mine"): Deren Typzeile
//    endet auf einen Kartennamen und darf nicht als zweite Karte zählen.
//
// Nutzung: node scripts/build-cards.mjs [lokale-datei.jsonl(.gz)]
import { createReadStream, createWriteStream, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createGunzip } from 'node:zlib';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { typeWordsForCard } from '../src/lib/typeline.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'public', 'data', 'cards.json');
const HEADERS = { 'User-Agent': 'mtg-scanner-build/1.0', Accept: 'application/json' };

// Layouts, die keine echten Spielkarten sind
const EXCLUDED_LAYOUTS = new Set(['token', 'double_faced_token', 'emblem', 'art_series', 'front_card']);
// Set-Typen, die es nicht auf Papier gibt bzw. keine Karten sind
const EXCLUDED_SET_TYPES = new Set(['alchemy', 'token', 'memorabilia']);
// Beide Hälften sind auf derselben Kartenseite als Titel gedruckt; Moxfield nutzt den vollen Namen
const SPLIT_LAYOUTS = new Set(['split']);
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

async function main() {
  const input = await openInput(process.argv[2]);
  const rl = createInterface({ input, crlfDelay: Infinity });
  const byName = new Map();
  const subCount = new Map();
  const landSub = new Set();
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
    if (!EXCLUDED_SET_TYPES.has(card.set_type) && /\bLand\b/.test(card.type_line || '')) {
      for (const f of (card.type_line || '').split(' // ')) if (/\bLand\b/.test(f.split(/\s+—\s+/)[0])) typeWordsForCard({ type_line: f }).sub.forEach((w) => landSub.add(w));
    }
    const entry = entryForCard(card);
    if (!entry) continue;
    const prev = byName.get(entry[0]);
    byName.set(entry[0], prev ? [...new Set([...prev, ...entry])] : entry);
  }
  const cards = [...byName.values()].sort((a, b) => a[0].localeCompare(b[0]));
  mkdirSync(dirname(OUT), { recursive: true });
  // Einzelfälle (Un-Karten mit Fantasie-Typen) weglassen
  const frequent = (m) => [...m].filter(([w, c]) => c >= 2 || landSub.has(w)).map(([w]) => w).sort();
  const typeWords = { sub: frequent(subCount) };
  writeFileSync(OUT, JSON.stringify({ updated: new Date().toISOString(), cards, typeWords }));
  console.log(`${lines} Oracle-Einträge gelesen, ${cards.length} Karten, ${typeWords.sub.length} Untertyp-Wörter nach ${OUT} geschrieben`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

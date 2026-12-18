// Prüfung gelesener Titel-Kandidaten, bevor sie als Karten gemeldet werden.
//
// Viele Kartennamen stehen auch anderswo auf Karten: als Zuschreibung im
// Flavor-Text ("—Jace Beleren"), als Schlüsselwort im Regeltext ("Flash"),
// in Erinnerungstexten ("... controls an Island.)"), als Teil der Typzeile
// ("Basic Land — Forest") oder als Kosten-Zeile ("Flashback {R}"). Hier wird
// verworfen, was nach Lesung oder Lage kein Titel sein kann, und jeder
// Erkennung ein Lage-Nachweis angehängt (siehe titleLayout).
import { local, sameLineNeighbor, titleLayout } from './titles.js';
import { normalize } from './matcher.js';

// Rohtext einer Lesung, die einen Namen getroffen hat: Titel tragen weder
// einen führenden Strich (Zuschreibung) noch Kosten in Klammern, und enden
// nur dann auf ein Satzzeichen, wenn der Name es selbst tut.
export function plausibleRead(text, alias) {
  const raw = (text || '').trim();
  if (!raw) return false;
  if (/^[—–\-~―]/.test(raw)) return false;
  if (/[{}]/.test(raw)) return false;
  const end = raw.slice(-1);
  if ('.,;:)'.includes(end) && !(alias || '').trim().endsWith(end)) return false;
  return true;
}

function angleDiff(a, b) {
  let d = Math.abs(a - b) % Math.PI;
  if (d > Math.PI / 2) d = Math.PI - d;
  return d;
}

// Steht links auf derselben Zeile eine gelesene Typzeile ("Basic Land —")?
// Dann ist der Kandidat ihr Ende, kein Titel.
function typeLineLeft(boxes, i, typeLineIdx) {
  const b = boxes[i];
  const c = Math.cos(b.angle), s = Math.sin(b.angle);
  for (const k of typeLineIdx) {
    if (k === i) continue;
    const o = boxes[k];
    if (o.h < 0.6 * b.h || o.h > 1.6 * b.h || angleDiff(o.angle, b.angle) > 0.15) continue;
    const dx = o.cx - b.cx, dy = o.cy - b.cy;
    const u = dx * c + dy * s, v = -dx * s + dy * c;
    if (Math.abs(v) > 0.5 * b.h) continue;
    const gap = -u - o.w / 2 - b.w / 2;
    if (gap > -0.5 * b.h && gap < 12 * b.h) return true;
  }
  return false;
}

// Ende der Typzeile derselben Karte ("Basic Land — Forest" unter "Forest"):
// gleicher Name 5–15 Titelhöhen tiefer und 3–9 nach rechts versetzt (innerhalb
// der Karte). Aufgefächerte gleiche Karten stehen dagegen linksbündig
// untereinander, die schräg anliegende gleiche Karte eine Kartenbreite (11 h)
// weiter rechts.
export function typeLineEcho(title, other) {
  const h = Math.max(title.h, 1);
  const p = local(title, other);
  const leftShift = p.u - other.w / 2 + title.w / 2;
  return p.v >= 5 * h && p.v <= 15 * h && leftShift >= 3 * h && leftShift <= 9 * h;
}

// Rechteck über zwei Boxen derselben Zeile (a links, b rechts)
function union(a, b) {
  const ux = Math.cos(a.angle), uy = Math.sin(a.angle);
  const left = -a.w / 2;
  const right = (b.cx - a.cx) * ux + (b.cy - a.cy) * uy + b.w / 2;
  const mid = (left + right) / 2;
  return { cx: a.cx + ux * mid, cy: a.cy + uy * mid, w: right - left, h: Math.max(a.h, b.h), angle: a.angle };
}

// items: je gelesenem Kandidaten {bi, m, r, flipped, text}
//   bi: Box-Index; m: Treffer (oder null); r: {text, conf} der besten Lesung;
//   flipped: Treffer kam aus der um 180° gedrehten Lesung; text: Lesung in
//   normaler Richtung (zum Zusammensetzen zerteilter Titel)
// typeLineIdx: Box-Indizes der als Typzeile gelesenen Kandidaten
// risky: normalisierte Namen, die einen Lage-Nachweis brauchen
// known: Box-Indizes bekannter Titel, die nicht gelesen wurden (Skip-Regionen
//        im Ausbreiten-Modus); sie gelten als Titel mit Nachweis für Fächer
export function judgeTitles(boxes, items, { matcher, risky = new Set(), typeLineIdx = new Set(), known = [] } = {}) {
  const byBox = new Map(items.map((it) => [it.bi, it]));
  const used = new Set();
  const found = [];
  // Zerteilte Titel ("Flaring" | "Pain") zusammensetzen
  for (const it of items) {
    if (used.has(it.bi) || it.flipped || !it.text) continue;
    const j = sameLineNeighbor(boxes, it.bi, +1, 1.0);
    const nb = byBox.get(j);
    if (!nb || used.has(j) || nb.flipped || !nb.text) continue;
    const text = `${it.text} ${nb.text}`;
    const m = matcher.match(text);
    if (!m?.accepted || !plausibleRead(text, m.alias)) continue;
    if (m.score < Math.max(it.m?.score ?? 0, nb.m?.score ?? 0)) continue;
    used.add(it.bi);
    used.add(j);
    found.push({ m, r: { text, conf: Math.min(it.r.conf, nb.r.conf) }, flipped: false, bi: it.bi, merged: j, rect: union(boxes[it.bi], boxes[j]) });
  }
  for (const it of items) {
    if (used.has(it.bi) || !it.m) continue;
    const b = boxes[it.bi];
    found.push({ m: it.m, r: it.r, flipped: it.flipped, bi: it.bi, rect: { cx: b.cx, cy: b.cy, w: b.w, h: b.h, angle: it.flipped ? b.angle + Math.PI : b.angle } });
  }
  // Geometrie mit Leserichtung der Treffer (Karte auf dem Kopf: andersherum)
  const g = boxes.map((b) => ({ ...b }));
  for (const d of found) {
    g[d.bi] = { ...d.rect };
    if (d.merged !== undefined) g[d.merged] = { ...g[d.merged], h: 0 };
  }
  // Teil einer längeren Zeile: direkt links steht weiterer Text derselben Höhe
  const lines = found.filter((d) => sameLineNeighbor(g, d.bi, -1, 1.0) < 0 && !typeLineLeft(g, d.bi, typeLineIdx));
  // Ende der Typzeile einer gleichnamigen Karte (nur gefährdete Namen stehen
  // in Typzeilen); ein Echo selbst ist kein Titel, der eins wirft
  const isRisky = (d) => risky.has(normalize(d.m.alias));
  const echo = new Set();
  const m = Math.atan2(lines.reduce((a, d) => a + Math.sin(d.rect.angle || 0), 0), lines.reduce((a, d) => a + Math.cos(d.rect.angle || 0), 0));
  const down = (d) => -d.rect.cx * Math.sin(m) + d.rect.cy * Math.cos(m);
  for (const d of [...lines].sort((a, b) => down(a) - down(b)))
    if (isRisky(d) && lines.some((t) => t !== d && !echo.has(t) && t.m.name === d.m.name && typeLineEcho(t.rect, d.rect))) echo.add(d);
  const keep = lines.filter((d) => !echo.has(d));
  // Lage-Nachweis; aufgefächerte Titel erben ihn vom darunterliegenden
  const titles = [...keep.map((d) => d.bi), ...known];
  const proven = new Set(known);
  const solid = new Set(keep.filter((d) => !isRisky(d)).map((d) => d.bi));
  for (let pass = 0, changed = true; pass < 8 && changed; pass++) {
    changed = false;
    for (const d of keep) {
      if (d.layout) continue;
      d.layout = titleLayout(g, d.bi, titles, proven, solid);
      if (d.layout) {
        proven.add(d.bi);
        changed = true;
      }
    }
  }
  return keep.map((d) => ({
    name: d.m.name,
    alias: d.m.alias,
    text: d.r.text,
    score: d.m.score,
    conf: d.r.conf,
    flipped: d.flipped,
    rect: d.rect,
    layout: d.layout || null,
    risky: risky.has(normalize(d.m.alias)),
    box: d.bi,
  }));
}

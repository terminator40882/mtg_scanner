// Auswahl der Textzeilen, die Kartentitel sein können, bevor die (teurere)
// Texterkennung läuft, und Prüfung, ob ein erkannter Name wirklich ein Titel ist.
//
// Idee: Ein Kartentitel steht allein. Darüber ist der Kartenrand, darunter das
// Bild. Regeltext- und Flavor-Zeilen haben dagegen dicht darüber oder darunter
// eine weitere Zeile ähnlicher Höhe.

function angleDiff(a, b) {
  let d = Math.abs(a - b) % Math.PI;
  if (d > Math.PI / 2) d = Math.PI - d;
  return d;
}

// Nachbarn einer Box in Richtung ihrer Normalen (beide Seiten).
// Rückgabe: {before: minimaler Abstand auf der einen Seite, after: auf der anderen}
// in Einheiten der Box-Höhe (Infinity = kein Nachbar)
// minRel: nur Nachbarn mit mindestens dieser relativen Schrifthöhe zählen
export function perpendicularGaps(boxes, i, minRel = 0.6) {
  const b = boxes[i];
  const ux = Math.cos(b.angle), uy = Math.sin(b.angle);
  const vx = -uy, vy = ux;
  let before = Infinity, after = Infinity;
  for (let j = 0; j < boxes.length; j++) {
    if (j === i) continue;
    const o = boxes[j];
    if (o.h < minRel * b.h || o.h > 1.8 * b.h) continue; // nur ähnlich große Schrift zählt
    if (angleDiff(o.angle, b.angle) > 0.26) continue;
    const dx = o.cx - b.cx, dy = o.cy - b.cy;
    const along = dx * ux + dy * uy;
    const perp = dx * vx + dy * vy;
    // Überlappung in Leserichtung
    if (Math.abs(along) > (b.w + o.w) / 2 - 0.2 * Math.min(b.w, o.w)) continue;
    const gap = (Math.abs(perp) - (b.h + o.h) / 2) / b.h;
    if (perp < 0) before = Math.min(before, gap);
    else after = Math.min(after, gap);
  }
  return { before, after };
}

export function isIsolated(gaps, minGap = 0.8) {
  return gaps.before >= minGap && gaps.after >= minGap;
}

// Zeile ähnlicher Höhe 5–12 Höhen über Box i, linke Kanten höchstens 1,5
// Höhen auseinander: i ist wohl die Typzeile dieser Karte. (Bei einer Karte
// auf dem Kopf läge der Titel darunter; dann bleibt es beim Kandidaten.)
function titleAbove(boxes, i) {
  const b = boxes[i];
  const h = Math.max(b.h, 1);
  return boxes.some((o, j) => {
    if (j === i || o.h < 0.85 * h || o.h > 1.33 * h || angleDiff(o.angle, b.angle) > 0.15) return false;
    const c = Math.cos(b.angle), s = Math.sin(b.angle);
    const dx = o.cx - b.cx, dy = o.cy - b.cy;
    const u = dx * c + dy * s, v = -dx * s + dy * c;
    return v <= -5 * h && v >= -12 * h && Math.abs(u - o.w / 2 + b.w / 2) <= 1.5 * h;
  });
}

// Liefert Indizes der Titel-Kandidaten, nach Priorität sortiert.
// skip: Liste von Kreisen {cx, cy, r}, deren Inhalt schon bekannt ist
export function selectTitleCandidates(boxes, { max = 40, minHeight = 7, minGap = 0.8, skip = [] } = {}) {
  const out = [];
  const relaxed = [];
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (b.h < minHeight) continue;
    if (b.w / b.h < 1.4) continue;
    if (skip.some((s) => Math.hypot(s.cx - b.cx, s.cy - b.cy) < s.r)) continue;
    const gaps = perpendicularGaps(boxes, i);
    const prio = b.score * Math.min(b.h, 40);
    if (isIsolated(gaps, minGap)) out.push({ i, prio });
    // Kleinere Schrift dicht auf einer Seite, die andere Seite frei: Titel
    // mit Text direkt darunter (Sagas, Klassen). Regeltext hat gleich große
    // Nachbarn; Typzeilen haben ihren Titel darüber.
    else if (Math.max(gaps.before, gaps.after) >= minGap && isIsolated(perpendicularGaps(boxes, i, 0.9), minGap) && !titleAbove(boxes, i)) relaxed.push({ i, prio: prio * 0.5 });
  }
  // nur in Titelgröße (Fußzeilen, Stärke/Widerstand u. Ä. sind kleiner);
  // ohne Vergleich (Nahaufnahme einer Karte) alle
  const hs = out.map((o) => boxes[o.i].h).sort((a, b) => a - b);
  const typical = hs.length >= 2 ? hs[hs.length >> 1] : 0;
  for (const r of relaxed) if (boxes[r.i].h >= 0.85 * typical) out.push(r);
  out.sort((a, b) => b.prio - a.prio);
  return out.slice(0, max).map((o) => o.i);
}

// Liegt eine Zeile (z. B. eine Typzeile) auf derselben Karte unterhalb des
// Titels? Gerechnet in Titel-Koordinaten (x entlang der Schrift, y nach unten;
// bei einer Karte auf dem Kopf ist der Titelwinkel um π gedreht). Eine Karte
// ist etwa 15 Titelhöhen hoch und 11 breit; die Typzeile liegt etwa 8–9
// Titelhöhen unter dem Titel, bei Tokens mit großem Bild etwas tiefer.
export function typeLineBelow(title, line) {
  const dx = line.cx - title.cx, dy = line.cy - title.cy;
  const c = Math.cos(title.angle), s = Math.sin(title.angle);
  const u = dx * c + dy * s; // entlang der Schrift
  const v = -dx * s + dy * c; // nach unten
  const h = Math.max(title.h, 1);
  return v >= 3 * h && v <= 14 * h && Math.abs(u) <= 7 * h;
}

// Lage von Box o im Koordinatensystem des Titels t (u entlang der Schrift,
// v nach unten, in Pixeln)
export function local(t, o) {
  const c = Math.cos(t.angle), s = Math.sin(t.angle);
  const dx = o.cx - t.cx, dy = o.cy - t.cy;
  return { u: dx * c + dy * s, v: -dx * s + dy * c };
}

// Box direkt links oder rechts auf derselben Zeile (ähnliche Schrifthöhe,
// Lücke kleiner als `maxGap` Höhen). Rückgabe: Index oder -1.
// side: -1 links, +1 rechts
export function sameLineNeighbor(boxes, i, side = -1, maxGap = 1.0) {
  const b = boxes[i];
  let best = -1, bestGap = Infinity;
  for (let j = 0; j < boxes.length; j++) {
    if (j === i) continue;
    const o = boxes[j];
    if (o.h < 0.7 * b.h || o.h > 1.4 * b.h || angleDiff(o.angle, b.angle) > 0.15) continue;
    if (o.w < 1.2 * o.h) continue; // Manasymbole u. Ä.
    const { u, v } = local(b, o);
    if (Math.abs(v) > 0.4 * b.h) continue;
    const gap = side < 0 ? -u - o.w / 2 - b.w / 2 : u - o.w / 2 - b.w / 2;
    if (gap < -1.0 * b.h || gap > maxGap * b.h) continue; // Boxen überlappen etwas
    if (gap < bestGap) [best, bestGap] = [j, gap];
  }
  return best;
}

// Nachweis, dass Box i der Titel einer Karte ist (für Namen, die auch im
// Regeltext, in Typzeilen oder Zuschreibungen vorkommen). Gerechnet in
// Titelhöhen h, linksbündig heißt: linke Kanten höchstens 1,5 h auseinander.
//  'type': Typzeile 5–18 h darunter (18: Vollbild-Länder), ähnlich hoch,
//          linksbündig, dazwischen das Kartenbild (keine Textzeile ab halber
//          Titelhöhe; kleine Flecken im Bild zählen nicht)
//  'fan':  ein weiterer Titel (Index in `titles`, mit Nachweis) 1,5–7 h
//          darunter, linksbündig, ähnlich hoch, dazwischen nichts
// titles: Indizes anderer erkannter Titel; proven: Set der Indizes mit Nachweis
export function titleLayout(boxes, i, titles = [], proven = new Set(), solid = new Set()) {
  const b0 = boxes[i];
  const h = Math.max(b0.h, 1);
  const left = -b0.w / 2;
  // Kurze Titel ("Fire") haben einen ungenauen Winkel: dann gilt der Median
  // der langen Textzeilen in der Nähe, sonst der der Vergleichszeile (in
  // Leserichtung des Titels)
  const short = b0.w < 3 * h;
  const turn = (a) => a + Math.round((b0.angle - a) / Math.PI) * Math.PI;
  let ref = null;
  if (short) {
    const near = boxes
      .filter((o) => o.w >= 4 * o.h && o.h >= 0.6 * h && o.h <= 1.6 * h && angleDiff(o.angle, b0.angle) <= 0.3 && Math.hypot(o.cx - b0.cx, o.cy - b0.cy) <= 20 * h)
      .map((o) => turn(o.angle))
      .sort((a, c) => a - c);
    if (near.length) ref = near[near.length >> 1];
  }
  const frame = (o) => (short ? { ...b0, angle: ref ?? turn(o.angle) } : b0);
  const aligned = (o, p) => Math.abs(p.u - o.w / 2 - left) <= 1.5 * h;
  // Textzeile zwischen v0 und v1, die den Titel deutlich überdeckt (nicht nur
  // daneben liegende Karten oder Flecken im Bild, die ihn am Rand streifen)
  const bandEmpty = (b, v0, v1, minH) =>
    !boxes.some((p, k) => {
      if (k === i || p.h < minH * h || p.w < 2 * p.h || angleDiff(p.angle, b.angle) > 0.2) return false;
      const q = local(b, p);
      const overlap = Math.min(q.u + p.w / 2, b.w / 2) - Math.max(q.u - p.w / 2, left);
      return q.v > v0 && q.v < v1 && overlap > 0.5 * h;
    });
  for (let j = 0; j < boxes.length; j++) {
    if (j === i) continue;
    const o = boxes[j];
    if (o.h < 0.6 * h || o.h > 1.6 * h || angleDiff(o.angle, b0.angle) > (short ? 0.3 : 0.15)) continue;
    const b = frame(o);
    const p = local(b, o);
    if (p.v >= 5 * h && p.v <= 18 * h && aligned(o, p) && bandEmpty(b, 0.9 * h, p.v - 0.9 * h, 0.5)) return 'type';
  }
  for (const j of titles) {
    // Darunterliegender Titel mit Nachweis, oder ein sicherer Name (nicht
    // gefährdet) mit Abstand wie in einer geschindelten Spalte: Regeltext
    // hat dichtere Zeilen, und ein Name allein auf einer Zeile ist dort selten
    const ok = proven.has(j) ? 1.5 : solid.has(j) ? 2.5 : 0;
    if (j === i || !ok) continue;
    const o = boxes[j];
    if (o.h < 0.75 * h || o.h > 1.33 * h || angleDiff(o.angle, b0.angle) > (short ? 0.3 : 0.15)) continue;
    const b = o.w >= 3 * o.h ? frame(o) : b0;
    const p = local(b, o);
    if (p.v >= ok * h && p.v <= 7 * h && aligned(o, p) && bandEmpty(b, 0.8 * h, p.v - 0.8 * h, 0.3)) return 'fan';
  }
  return null;
}

// Boxen vor `rect` auf derselben Textzeile (in Leserichtung von rect; bei
// einer gedreht gelesenen Karte ist der Winkel schon um π gedreht), die
// nächste zuerst. Typzeilen werden von der Detektion gern geteilt: am
// Gedankenstrich ("Basic Land" | "— Island") oder an einem Manasymbol
// (Full-Art-Länder: "Basic Land  💧  Island"). maxGap in Zeilenhöhen.
// Liefert Indizes in `boxes`.
export function sameLineBoxesBefore(boxes, rect, { maxGap = 12 } = {}) {
  const ux = Math.cos(rect.angle), uy = Math.sin(rect.angle);
  const h = Math.max(rect.h, 1);
  const out = [];
  for (let j = 0; j < boxes.length; j++) {
    const o = boxes[j];
    const dx = o.cx - rect.cx, dy = o.cy - rect.cy;
    if (Math.hypot(dx, dy) < 0.25 * h) continue; // die Box selbst
    if (o.h < 0.7 * h || o.h > 1.4 * h) continue;
    if (angleDiff(o.angle, rect.angle) > 0.15) continue;
    const along = dx * ux + dy * uy;
    const perp = -dx * uy + dy * ux;
    if (Math.abs(perp) > 0.5 * h || along >= 0) continue;
    // Lücke zwischen dem Ende von o und dem Anfang von rect
    const gap = (-rect.w / 2 - (along + o.w / 2)) / h;
    if (gap < -0.3 || gap > maxGap) continue;
    out.push([gap, j]);
  }
  return out.sort((a, b) => a[0] - b[0]).map(([, j]) => j);
}

// Nächste Box davor auf derselben Zeile oder -1
export function sameLineBefore(boxes, rect, opts) {
  return sameLineBoxesBefore(boxes, rect, opts)[0] ?? -1;
}

// Zusammenfassung der Lesungen der Boxen davor (nächste zuerst): Ein
// Kartenname (Titel der Nachbarkarte) beendet die Suche, sonst zählt eine
// Typzeile irgendwo davor (dazwischen evtl. ein Manasymbol als Müll).
export function predecessorKind(kinds) {
  for (const k of kinds) if (k === 'name' || k === 'type') return k;
  return kinds.length ? 'other' : null;
}

// Welche Erkennungen sind in Wahrheit das hintere Stück einer Typzeile
// ("Basic Land — Island" → "Island", "Land — Urza's Mine" → "Urza's Mine")?
// dets: [{name, rect, pred}], pred = Lesung der Box davor auf derselben Zeile:
// 'type' (Typzeile, z. B. "Basic Land —"), 'name' (Titel einer Nachbarkarte),
// 'other' (unlesbar/Müll) oder null (keine Box davor).
//  (a) Davor steht eine Typzeile.
//  (b) Darüber steht derselbe Name als Titel im Typzeilen-Abstand, und das
//      Stück beginnt deutlich weiter rechts als der Titel (Titel stehen
//      linksbündig; aufgefächerte gleiche Karten haben bündige Titel).
// Liefert die Menge der Indizes, die keine Titel sind.
export function typeLineFragments(dets, { minIndent = 2.5 } = {}) {
  const out = new Set();
  dets.forEach((d, i) => {
    if (d.pred === 'type') {
      out.add(i);
      return;
    }
    if (d.pred === 'name') return;
    for (let j = 0; j < dets.length; j++) {
      const t = dets[j];
      if (j === i || t.name !== d.name || out.has(j)) continue;
      // in Titel-Koordinaten (wie typeLineBelow), aber am linken Rand gemessen:
      // das Stück einer Typzeile steht weit rechts in der Zeile
      const h = Math.max(t.rect.h, 1);
      const c = Math.cos(t.rect.angle), s = Math.sin(t.rect.angle);
      const dx = d.rect.cx - t.rect.cx, dy = d.rect.cy - t.rect.cy;
      const v = (-dx * s + dy * c) / h;
      const indent = (dx * c + dy * s - d.rect.w / 2 + t.rect.w / 2) / h;
      if (v >= 3 && v <= 14 && indent >= minIndent && indent <= 11) {
        out.add(i);
        return;
      }
    }
  });
  return out;
}

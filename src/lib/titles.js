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
export function perpendicularGaps(boxes, i) {
  const b = boxes[i];
  const ux = Math.cos(b.angle), uy = Math.sin(b.angle);
  const vx = -uy, vy = ux;
  let before = Infinity, after = Infinity;
  for (let j = 0; j < boxes.length; j++) {
    if (j === i) continue;
    const o = boxes[j];
    if (o.h < 0.6 * b.h || o.h > 1.8 * b.h) continue; // nur ähnlich große Schrift zählt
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

// Liefert Indizes der Titel-Kandidaten, nach Priorität sortiert.
// skip: Liste von Kreisen {cx, cy, r}, deren Inhalt schon bekannt ist
export function selectTitleCandidates(boxes, { max = 40, minHeight = 7, minGap = 0.8, skip = [] } = {}) {
  const out = [];
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (b.h < minHeight) continue;
    if (b.w / b.h < 1.4) continue;
    if (skip.some((s) => Math.hypot(s.cx - b.cx, s.cy - b.cy) < s.r)) continue;
    const gaps = perpendicularGaps(boxes, i);
    if (!isIsolated(gaps, minGap)) continue;
    out.push({ i, prio: b.score * Math.min(b.h, 40) });
  }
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

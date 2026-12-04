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

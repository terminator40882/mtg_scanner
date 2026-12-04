// Stapel-Modus: Karten werden einzeln vom Stapel genommen.
//
// Zustände:
//   armed            – bereit, die nächste Karte zu zählen
//   counted(name)    – Karte wurde gezählt; dieselbe Karte darf erst nach
//                      einem Kartenwechsel erneut zählen
// Gezählt wird nach `confirmReads` übereinstimmenden Lesungen innerhalb von
// `confirmWindow` ms, deren Titel an derselben Stelle im Bild steht (eine
// Karte, die gerade weggezogen wird, bestätigt also nichts).
//
// Ein Kartenwechsel liegt vor, wenn
//  (a) sich das Bild in der Mitte stark verändert hat, nachdem die
//      Kamerabewegung herausgerechnet wurde (Karte wird weggezogen; bloßes
//      Wackeln des Handys zählt nicht). Nötig ist ein sehr starker Ausschlag
//      oder zwei deutliche kurz hintereinander, oder
//  (b) der Titel für ≥ `absenceMs` nicht mehr gelesen wurde und es dabei
//      Bewegung gab (Hand verdeckt die Karte).
// Danach muss derselbe Name erneut stabil gelesen werden, und zwar NACH dem
// Ende der Bewegung. Ein anderer Name zählt sofort (nach Bestätigung).
//
// Zeiten: t der OCR-Lesung und t der Bewegungsmessung beziehen sich auf den
// Aufnahmezeitpunkt des Kamerabilds. Die Ergebnisse kommen aber zeitversetzt
// an (OCR ist langsamer). Deshalb wird die Bewegung kurz gepuffert und nach
// einer Zählung ab deren Aufnahmezeitpunkt neu ausgewertet.

export class StackCounter {
  constructor(opts = {}) {
    this.opts = {
      confirmReads: 2,
      confirmWindow: 1500,
      absenceMs: 250,
      motionThreshold: 10, // ab hier gilt ein Bild als "in Bewegung"
      changeThreshold: 14, // Restbewegung (nach Kompensation) für Fall (a)
      changeWindow: 1000, // zwei Ausschläge innerhalb dieser Zeit
      ...opts,
    };
    this.reset();
  }

  reset() {
    this.state = 'armed';
    this.current = null; // zuletzt gezählter Name
    this.countT = 0; // Aufnahmezeit der Lesung, die gezählt hat
    this.reads = []; // [{name, t, rect}]
    this.lastSeen = 0;
    this.lastT = 0;
    this.absentSince = null;
    this.lastMotionT = -Infinity; // Zeitpunkt der letzten deutlichen Bewegung
    this.motionHist = []; // [{t, residual, value}] der letzten Sekunden
    this.resetChange();
  }

  resetChange() {
    this.motionSinceCount = 0;
    this.changeHits = [];
    this.changeSeen = false;
  }

  // Bewegungsmaß vom Vision-Worker.
  // residual: Bildänderung nach Herausrechnen der Kamerabewegung (null, wenn
  //           das Tracking für dieses Bild nicht geklappt hat)
  // raw:      unkompensierte Bildänderung (Ersatz, wenn residual fehlt)
  onMotion(residual, t = this.lastT, raw = residual) {
    const value = residual ?? raw ?? 0;
    if (value >= this.opts.motionThreshold) this.lastMotionT = Math.max(this.lastMotionT, t);
    this.motionHist.push({ t, residual, value });
    if (this.motionHist.length > 64) this.motionHist.shift();
    if (this.state === 'counted' && t > this.countT) this.applyMotion(t, residual, value);
    this.updateChange();
  }

  applyMotion(t, residual, value) {
    this.motionSinceCount = Math.max(this.motionSinceCount, value);
    const { changeThreshold, changeWindow } = this.opts;
    // Nur die kompensierte Messung darf einen Wechsel auslösen
    if (residual == null || residual < changeThreshold) return;
    this.changeHits = this.changeHits.filter((x) => t - x <= changeWindow);
    this.changeHits.push(t);
    if (residual >= 2 * changeThreshold || this.changeHits.length >= 2) this.changeSeen = true;
  }

  updateChange() {
    if (this.state !== 'counted' || this.changeSeen) return;
    if (this.absentSince !== null && this.lastT - this.lastSeen >= this.opts.absenceMs && this.motionSinceCount >= this.opts.motionThreshold) {
      this.changeSeen = true;
    }
  }

  // Ergebnis eines OCR-Frames. detection: {name, rect?} oder null (kein Titel).
  // Rückgabe: Name, wenn gezählt werden soll, sonst null.
  onFrame(t, detection) {
    this.lastT = Math.max(this.lastT, t);
    const name = detection?.name || null;
    if (this.state === 'counted') {
      if (name === this.current) {
        this.lastSeen = t;
        if (!this.changeSeen) this.absentSince = null;
      } else if (this.absentSince === null) {
        this.absentSince = t;
      }
      this.updateChange();
    }
    if (!name) return null;
    this.reads.push({ name, t, rect: detection.rect || null });
    this.reads = this.reads.filter((r) => t - r.t <= this.opts.confirmWindow);

    const mayCount = this.state === 'armed' || name !== this.current || this.changeSeen;
    if (!mayCount) return null;
    let same = this.reads.filter((r) => r.name === name);
    // Gleicher Name: Bestätigung muss nach dem Ende der Bewegung liegen
    if (this.state === 'counted' && name === this.current) same = same.filter((r) => r.t > this.lastMotionT);
    if (same.length < this.opts.confirmReads) return null;
    if (!consistent(same.slice(-this.opts.confirmReads))) return null;
    this.count(name, t);
    return name;
  }

  count(name, t) {
    this.state = 'counted';
    this.current = name;
    this.countT = t;
    this.lastSeen = t;
    this.absentSince = null;
    this.reads = [];
    this.resetChange();
    // Bewegung, die nach der Aufnahme dieses Bildes gemessen wurde, zählt schon
    for (const m of this.motionHist) if (m.t > t) this.applyMotion(m.t, m.residual, m.value);
  }

  // Manuelles "+1" (letzte Karte noch einmal)
  manualRepeat() {
    return this.current;
  }

  get status() {
    if (this.state === 'armed') return { state: 'armed' };
    return { state: this.changeSeen ? 'ready-again' : 'counted', name: this.current };
  }
}

// Lesungen stammen von einer ruhig liegenden Karte: Titel an derselben Stelle
// und in derselben Größe (ohne Positionsangaben: keine Prüfung)
export function consistent(reads) {
  const rects = reads.map((r) => r.rect).filter(Boolean);
  if (rects.length < 2) return true;
  const ref = rects[rects.length - 1];
  return rects.every((r) => {
    const h = (r.h + ref.h) / 2;
    return Math.abs(r.cx - ref.cx) <= 1.5 * h && Math.abs(r.cy - ref.cy) <= h && r.h / ref.h > 0.7 && r.h / ref.h < 1.43;
  });
}

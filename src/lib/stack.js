// Stapel-Modus: Karten werden einzeln vom Stapel genommen.
//
// Zustände:
//   armed            – bereit, die nächste Karte zu zählen
//   counted(name)    – Karte wurde gezählt; dieselbe Karte darf erst nach
//                      einem Kartenwechsel erneut zählen
// Gezählt wird nach `confirmReads` übereinstimmenden Lesungen innerhalb von
// `confirmWindow` ms, deren Titel an derselben Stelle im Bild steht (eine
// Karte, die gerade weggezogen wird, bestätigt also nichts). Bei langsamer OCR
// (z. B. ohne GPU) wächst das Fenster mit dem Abstand der OCR-Ergebnisse.
//
// Ein Kartenwechsel liegt vor, wenn
//  (a) sich das Bild in der Mitte stark verändert hat, nachdem die
//      Kamerabewegung herausgerechnet wurde (Karte wird weggezogen; bloßes
//      Wackeln des Handys zählt nicht). Nötig ist ein sehr starker Ausschlag
//      (mit einem weiteren deutlichen: Wechsel, allein: s. Geraderücken) oder
//      drei deutliche kurz hintereinander (langsames Wegziehen); zwei
//      mittlere allein sind Geraderücken oder Wackeln, oder
//  (b) der Titel für ≥ `absenceMs` und in ≥ `absenceReads` Lesungen
//      hintereinander nicht mehr gelesen wurde und es dabei Bewegung gab
//      (Hand verdeckt die Karte; eine einzelne verpasste Lesung reicht nicht).
// Danach muss derselbe Name erneut stabil gelesen werden, und zwar NACH dem
// Ende der Bewegung. Ein anderer Name zählt sofort (nach Bestätigung).
//
// Absicherungen:
//  - Ein anderer Name ohne erkannten Wechsel braucht eine Lesung mehr, ohne
//    dass dazwischen die gezählte Karte gelesen wurde (Fehllesung "A B A").
//    Die zuvor gezählte Karte (eben weggezogen, liegt noch im Bild) zählt
//    ohne Wechsel gar nicht.
//  - Ein einzelner starker Ausschlag, nach dem derselbe Titel an derselben
//    Stelle steht, war Geraderücken, kein Wechsel.
//  - Fall (b) braucht Bewegung nach Kompensation oder ein scharfes Bild ohne
//    Titel: Fehlt der Titel nur in verwackelten Bildern, war es Unschärfe.
//  - Gezählt, während die Karte noch in Bewegung war: Bis zum ersten ruhigen
//    Bild ist schwächere Bewegung das Nachschwingen derselben Karte und
//    zählt für keinen Wechsel (nur ein deutlicher Ausschlag zählt).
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
      absenceReads: 2,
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
    this.previous = null; // davor gezählter Name
    this.countT = 0; // Aufnahmezeit der Lesung, die gezählt hat
    this.countRect = null; // Lage des gezählten Titels
    this.reads = []; // [{name, t, rect}]
    this.lastSeen = 0;
    this.lastT = 0;
    this.absentSince = null;
    this.lastMotionT = -Infinity; // Zeitpunkt der letzten deutlichen Bewegung
    this.settling = false; // gezählt in Bewegung, noch kein ruhiges Bild seitdem
    this.frameTs = []; // Zeit des letzten OCR-Ergebnisses
    this.gaps = []; // Abstände der letzten OCR-Ergebnisse (ms)
    this.motionHist = []; // [{t, residual, value}] der letzten Sekunden
    this.resetChange();
  }

  resetChange() {
    this.motionSinceCount = 0; // stärkste Bewegung seit der Zählung (kompensiert, sonst roh)
    this.residualSinceCount = 0; // ... nur kompensiert
    this.changeHits = [];
    this.changeSeen = false;
    this.changeKind = null; // 'single' | 'double' | 'absence'
    this.sharpMiss = false; // Titel fehlte in einem scharfen Bild
    this.misses = 0; // Lesungen ohne die gezählte Karte in Folge
  }

  // Bewegungsmaß vom Vision-Worker.
  // residual: Bildänderung nach Herausrechnen der Kamerabewegung (null, wenn
  //           das Tracking für dieses Bild nicht geklappt hat)
  // raw:      unkompensierte Bildänderung (Ersatz, wenn residual fehlt)
  // blurry:   Bild verwackelt (deutlich unschärfer als zuletzt üblich)
  onMotion(residual, t = this.lastT, raw = residual, blurry = false) {
    const value = residual ?? raw ?? 0;
    if (value >= this.opts.motionThreshold) this.lastMotionT = Math.max(this.lastMotionT, t);
    this.motionHist.push({ t, residual, value, blurry });
    if (this.motionHist.length > 64) this.motionHist.shift();
    if (this.state === 'counted' && t > this.countT) this.applyMotion(t, residual, value);
    this.updateChange();
  }

  applyMotion(t, residual, value) {
    if (this.settling) {
      if (value < this.opts.motionThreshold) {
        this.settling = false;
        return;
      }
      if ((residual ?? 0) < this.opts.changeThreshold) return;
    }
    this.motionSinceCount = Math.max(this.motionSinceCount, value);
    if (residual != null) this.residualSinceCount = Math.max(this.residualSinceCount, residual);
    const { changeThreshold, changeWindow } = this.opts;
    // Nur die kompensierte Messung darf einen Wechsel auslösen
    if (residual == null || residual < changeThreshold) return;
    this.changeHits = this.changeHits.filter((x) => t - x.t <= changeWindow);
    this.changeHits.push({ t, residual });
    const strong = this.changeHits.some((x) => x.residual >= 2 * changeThreshold);
    if (this.changeHits.length >= 3 || (this.changeHits.length >= 2 && strong)) this.see('double');
    else if (residual >= 2 * changeThreshold) this.see('single');
  }

  see(kind) {
    if (this.changeSeen && this.changeKind !== 'single') return;
    this.changeSeen = true;
    this.changeKind = kind;
  }

  updateChange() {
    if (this.state !== 'counted' || (this.changeSeen && this.changeKind !== 'single')) return;
    if (this.absentSince === null || this.lastT - this.lastSeen < this.opts.absenceMs || this.misses < this.opts.absenceReads) return;
    const o = this.opts;
    // Bewegung nach Kompensation, oder Rohbewegung und ein scharfes Bild in der Zeit ohne Titel
    if (this.residualSinceCount >= o.motionThreshold || (this.motionSinceCount >= o.motionThreshold && this.sharpMiss)) this.see('absence');
  }

  // Ergebnis eines OCR-Frames. detection: {name, rect?} oder null (kein Titel).
  // Rückgabe: Name, wenn gezählt werden soll, sonst null.
  onFrame(t, detection) {
    if (this.frameTs.length && t > this.frameTs.at(-1)) this.gaps.push(t - this.frameTs.at(-1));
    if (this.gaps.length > 8) this.gaps.shift();
    this.frameTs = [t];
    this.lastT = Math.max(this.lastT, t);
    const name = detection?.name || null;
    if (this.state === 'counted') {
      if (name === this.current) {
        this.lastSeen = t;
        if (!this.changeSeen) {
          this.absentSince = null;
          this.misses = 0;
        }
      } else {
        if (this.absentSince === null) this.absentSince = t;
        this.misses++;
        // Bewegungsmessung zum selben Bild: war es scharf?
        const m = this.motionHist.filter((x) => x.t <= t).at(-1);
        if (m && !m.blurry) this.sharpMiss = true;
      }
      this.updateChange();
    }
    if (!name) return null;
    // Ohne Lage-Nachweis (gefährdeter Name, womöglich Regeltext): zeigt nur an,
    // dass die Karte noch daliegt, bestätigt aber keine Zählung
    if (detection.weak) return null;
    const rect = detection.rect || null;
    this.reads.push({ name, t, rect });
    this.reads = this.reads.filter((r) => t - r.t <= this.confirmWindow());

    const counted = this.state === 'counted';
    const mayCount = !counted || name !== this.current || this.changeSeen;
    if (!mayCount) return null;
    // Ohne erkannten Wechsel: die eben weggezogene Karte zählt nicht noch einmal
    if (counted && !this.changeSeen && name === this.previous) return null;
    let same = this.reads.filter((r) => r.name === name);
    let need = this.opts.confirmReads;
    if (counted && name === this.current) {
      // Gleicher Name: Bestätigung muss nach dem Ende der Bewegung liegen
      same = same.filter((r) => r.t > this.lastMotionT);
      // Nur ein Ausschlag und der Titel steht noch da: Karte geradegerückt
      if (this.changeKind === 'single' && t > this.lastMotionT && rect && this.countRect && consistent([{ rect: this.countRect }, { rect }])) {
        this.resetChange();
        return null;
      }
    } else if (counted && !this.changeSeen) {
      // Anderer Name ohne Wechsel: eine Lesung mehr, alle nach der letzten der gezählten Karte
      same = same.filter((r) => r.t > this.lastSeen);
      need++;
    }
    if (same.length < need) return null;
    if (!consistent(same.slice(-need))) return null;
    this.count(name, t, rect);
    return name;
  }

  // Zwei Lesungen dürfen so weit auseinanderliegen: mindestens confirmWindow,
  // bei langsamer OCR das 2,5-Fache des üblichen Abstands der Ergebnisse
  confirmWindow() {
    if (!this.gaps.length) return this.opts.confirmWindow;
    const g = [...this.gaps].sort((a, b) => a - b)[this.gaps.length >> 1];
    return Math.max(this.opts.confirmWindow, Math.min(4000, 2.5 * g));
  }

  count(name, t, rect = null) {
    this.state = 'counted';
    if (this.current !== name) this.previous = this.current;
    this.current = name;
    this.countRect = rect;
    this.countT = t;
    this.lastSeen = t;
    this.absentSince = null;
    this.reads = [];
    this.resetChange();
    // Noch in Bewegung, als das Bild aufgenommen wurde: Karte schwingt nach
    const at = this.motionHist.filter((m) => m.t <= t).at(-1);
    this.settling = !!at && t - at.t <= 500 && at.value >= this.opts.motionThreshold;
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

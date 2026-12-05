// Ausbreiten-Modus: Karten liegen auf dem Tisch, die Kamera fährt darüber.
//
// Jede erkannte Karte bekommt über die Kamerabewegung (Homographien vom
// Vision-Worker) eine Position im Tisch-Koordinatensystem ("Welt").
// Eine physische Karte = eine Instanz {name, Position}. Dieselbe Karte in
// vielen Frames trifft immer wieder dieselbe Instanz; zwei gleiche Karten an
// verschiedenen Orten sind zwei Instanzen.
//
// Reißt das Tracking ab, beginnt ein neues Segment mit eigenem Koordinaten-
// system. Sobald darin ≥ 2 schon bekannte Karten wiedererkannt werden, wird
// das Segment per Ähnlichkeitstransformation in die Welt eingefügt.
//
// Neu ausrichten: Die Kette der Homographien driftet mit der Zeit. Weil die
// Karten liegen bleiben, sind wiedererkannte Karten Landmarken: Liegen sie im
// Bild woanders als gespeichert, ist die Kameraposition falsch, nicht die
// Karte neu. Die Korrektur gilt dann für alle Bilder des Segments (auch die
// schon nachfolgenden, denn das OCR-Ergebnis kommt verzögert an).
//  - kleine Korrektur: Suchradius wächst mit der Kamerafahrt seit der letzten
//    Ausrichtung (eine gleich aussehende Nachbarreihe wird so nicht
//    fälschlich auf eine bekannte gezogen)
//  - große Neuausrichtung: nur mit ≥ 3 eindeutigen, sicher verorteten Karten
//  - Karten, die in der Zwischenzeit mit falscher Position neu angelegt wurden
//    ("Phantome"), werden danach mit dem Original verschmolzen
//
// Leerstellen: Der OCR-Worker meldet alle Textzeilen des Bilds. Liegt eine
// bekannte Karte laut Kameraposition mitten im Bild, aber dort ist keine
// Zeile, liegt sie nicht (mehr) dort ("miss"). Taucht gleichzeitig in der
// Nähe eine gleichnamige Karte auf, ist das dieselbe Karte:
//  - bestätigen keine anderen Karten die Kameraposition, ist die Position
//    gedriftet: per Verschiebung korrigieren (auch mit nur einer Karte im Bild)
//  - bestätigen andere Karten die Position, wurde die Karte verschoben
// Karten mit wiederholter Leerstelle zeigt das Overlay nicht mehr an.
//
// Zwei verschiedene Karten können nicht am selben Platz liegen: Eine
// Einfügung, bei der eine Karte auf einer anderen landet, ist falsch. Und
// ein Segment, das (noch) nicht eingefügt werden kann (z. B. nach einer
// leeren Fläche ohne Tracking), darf eine gleichnamige Karte zusätzlich
// zählen, wenn sie nachweislich nicht die bekannte sein kann.
import { IDENTITY, applyH, matInv, matMul, localScale, ransacSimilarity } from './geometry.js';

// Standardländer gibt es oft mehrfach in gleicher Anordnung: für die große
// Neuausrichtung nicht eindeutig genug
const BASIC_LAND = /^(snow-covered )?(plains|island|swamp|mountain|forest|wastes)$/i;

// Kartenbreite ≈ 11 × Höhe der Titel-Textbox (PP-OCR-Box inkl. Rand)
export const CARD_WIDTH_PER_TITLE_HEIGHT = 11;

// Winkel auf (-π, π]
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

// Mittlere Leserichtung einer Instanz (Kreismittel), null wenn unbekannt oder
// widersprüchlich (z. B. mal richtig herum, mal auf dem Kopf gelesen)
function thetaOf(inst) {
  if (!inst.tn) return null;
  const r = Math.hypot(inst.tc, inst.ts);
  return r >= 0.5 * inst.tn ? Math.atan2(inst.ts, inst.tc) : null;
}

// Gespeicherte Leserichtung mitdrehen (Instanz wird um `a` gedreht)
function rotateTheta(inst, a) {
  if (!inst.tn || !a) return;
  const c = Math.cos(a), s = Math.sin(a);
  [inst.tc, inst.ts] = [c * inst.tc - s * inst.ts, s * inst.tc + c * inst.ts];
}

// Ähnlichkeitstransformation, die Karte a auf Karte b legt (Drehung aus den
// Leserichtungen, Maßstab aus den Kartengrößen); null ohne Leserichtung
function pairTransform(a, b) {
  const ta = thetaOf(a), tb = thetaOf(b);
  if (ta === null || tb === null) return null;
  const rot = tb - ta, sc = b.unit / a.unit;
  const c = Math.cos(rot) * sc, s = Math.sin(rot) * sc;
  return [c, -s, b.x - (c * a.x - s * a.y), s, c, b.y - (s * a.x + c * a.y), 0, 0, 1];
}

export class SpreadCounter {
  constructor(opts = {}) {
    this.opts = {
      matchRadius: 0.6, // in Kartenbreiten
      altAliasRadius: 1.2, // Split-Karten: zwei Titel auf einer Karte
      nmsRadius: 0.2,
      confirmHits: 2,
      instantConfirmScore: 0.97,
      instantConfirmConf: 0.95,
      relocalizeMin: 2,
      historySize: 120,
      // Neu ausrichten (Strecken in Kartenbreiten, s = Kamerafahrt seit der
      // letzten Ausrichtung)
      refineBase: 0.6, // Suchradius kleine Korrektur: min(refineMax, refineBase + refineRate·s)
      refineRate: 0.25,
      refineMax: 1.5,
      globalRate: 0.5, // Suchradius große Neuausrichtung: refineBase + globalRate·s
      globalMin: 3, // so viele eindeutige Karten braucht die große Neuausrichtung
      freeTravel: 0.5, // so weit gilt die Position nach einer Ausrichtung noch als sicher
      relocalizeAngleTol: 0.2, // Einfügen: Drehung muss zu den Kartenwinkeln passen (rad)
      relocalizeScaleTol: 0.2, // ... und der Maßstab zu den Kartengrößen
      conflictRadius: 0.3, // so nah (Kartenbreiten) liegen zwei Karten "am selben Platz"
      isolationRadius: 0.6, // aufgefächerte Karten (enger als das) taugen nicht als Gegenbeweis
      distinctHits: 2, // so oft gelesen muss eine Karte sein, um zusätzlich zu zählen
      // Leerstellen (Kartenbreiten): Titel so weit im Bildinneren, kein Zeilen-
      // Mittelpunkt näher als missRadius -> dort liegt keine Karte
      missMarginX: 0.35,
      missMarginY: 0.1,
      missRadius: 0.35,
      driftMin: 1.2, // Suchradius Drift-Neuzuordnung: min(driftMax, max(driftMin, refineBase + globalRate·s))
      driftMax: 2.5,
      driftYoungHits: 3, // so jung (Lesungen) darf ein Phantom sein, das in die alte Karte aufgeht
      poseEvidence: 0.15, // so genau (Kartenbreiten) bestätigt eine andere Karte die Kameraposition
      staleMisses: 2, // ab so vielen Leerstellen in Folge zeigt das Overlay die Karte nicht mehr
      ...opts,
    };
    this.reset();
  }

  reset() {
    this.instances = []; // {id, name, aliases:Set, seg, x, y, unit, hits, confirmed, lastFrame, frames}
    this.nextId = 1;
    this.frames = new Map(); // frameId -> {seg, W}
    this.frameOrder = [];
    this.segments = new Map(); // seg -> {merged: bool, toWorld: 3x3 | null}
    this.seg = -1;
    this.maxSimultaneous = new Map();
    this.frameCounter = 0;
    this.lastTrackOk = false;
    this.travel = 0; // gesamte Kamerafahrt (Bildmitte) in Kartenbreiten
    this.anchorTravel = 0; // Stand bei der letzten erfolgreichen Ausrichtung
    this.prevTrack = null; // {seg, c}: Bildmitte des letzten Tracking-Bilds
    this.stats = { corrections: 0, relocalized: 0, merged: 0, driftFixes: 0, moved: 0 };
  }

  // ---------- Tracking ----------

  newSegment() {
    this.seg++;
    // Segment 0 ist die Welt
    this.segments.set(this.seg, { merged: this.seg === 0, toWorld: this.seg === 0 ? IDENTITY : null });
    this.anchorTravel = this.travel; // neues Koordinatensystem: Position per Definition sicher
    return this.seg;
  }

  // Vom Vision-Worker: H bildet Punkte im Referenz-Frame refId auf Punkte im
  // Frame id ab (Tracking-Koordinaten). reset = neues Segment.
  // width/height: Größe des Tracking-Bilds (für die Bildmitte)
  onTrack({ id, refId, H, reset, width = 640, height = 360 }) {
    let entry = null;
    if (reset || this.seg < 0) {
      this.newSegment();
      entry = { seg: this.seg, W: IDENTITY };
    } else if (H) {
      const ref = this.frames.get(refId);
      const inv = matInv(H);
      if (ref && inv) entry = { seg: ref.seg, W: matMul(ref.W, inv) };
      else if (!ref) {
        // Referenz unbekannt (z. B. nach "Neue Auslage"): sonst liefe die
        // ganze folgende Kette ins Leere -> wie ein Abriss behandeln
        this.newSegment();
        entry = { seg: this.seg, W: IDENTITY };
        reset = true;
      }
    }
    this.lastTrackOk = !!entry;
    if (!entry) return false;
    // Kamerafahrt mitschreiben (Bewegung der Bildmitte auf dem Tisch)
    const c = applyH(entry.W, width / 2, height / 2);
    if (!reset && this.prevTrack?.seg === entry.seg) {
      this.travel += Math.hypot(c[0] - this.prevTrack.c[0], c[1] - this.prevTrack.c[1]) / this.typicalUnit(entry.seg);
    }
    this.prevTrack = { seg: entry.seg, c };
    entry.travel = this.travel;
    this.frames.set(id, entry);
    this.frameOrder.push(id);
    while (this.frameOrder.length > this.opts.historySize) this.frames.delete(this.frameOrder.shift());
    return true;
  }

  // Typische Kartenbreite im Segment (Median), Ersatzwert vor der ersten Karte
  typicalUnit(seg) {
    const u = this.instances.filter((i) => i.seg === seg).map((i) => i.unit).sort((a, b) => a - b);
    return u.length ? u[u.length >> 1] : 100;
  }

  // Liefert Frame-Transformation (Tracking-Koordinaten -> Segment) oder null
  frameTransform(id) {
    return this.frames.get(id) || null;
  }

  // ---------- Erkennungen ----------

  // detections: [{name, alias, score, conf, rect:{cx,cy,w,h,angle}}] in Tracking-Koordinaten
  // view (optional): {lines: [[cx, cy, h], ...] alle Textzeilen des Bilds,
  // width, height} in Tracking-Koordinaten, für die Leerstellen
  onDetections(frameId, detections, view = null) {
    const fr = this.frames.get(frameId);
    if (!fr) return { used: false, reason: 'untracked' };
    this.frameCounter++;
    const seg = fr.seg;

    // Weltpositionen berechnen
    let dets = this.nms(detections.map((d) => this.toSeg(d, fr.W)));

    // Maximal gleichzeitig sichtbar (Untergrenze für die Anzahl)
    const perName = new Map();
    for (const d of dets) if (this.isStrong(d)) perName.set(d.name, (perName.get(d.name) || 0) + 1);
    for (const [n, c] of perName) if (c > (this.maxSimultaneous.get(n) || 0)) this.maxSimultaneous.set(n, c);

    // Neu ausrichten: bekannte Karten ziehen die Kameraposition gerade
    const travel = fr.travel ?? this.travel;
    const since = Math.max(0, travel - this.anchorTravel);
    const pose = this.refinePose(dets, seg, since);
    if (pose?.corr) {
      if (pose.global) this.stats.relocalized++;
      this.applyCorrection(seg, pose.corr, travel);
      dets = this.nms(detections.map((d) => this.toSeg(d, fr.W)));
    }
    if (pose) this.anchorTravel = Math.max(this.anchorTravel, travel);

    // Leerstellen: bekannte Karten, die laut Position im Bild liegen müssten
    this.checkMisses(seg, fr.W, view);
    let assigned = this.assign(dets, seg);
    // Gleichnamige Karte neben einer Leerstelle: Drift oder verschobene Karte
    const fix = this.driftFix(dets, assigned, seg, since, travel);
    if (fix) {
      if (fix === 'drift') dets = this.nms(detections.map((d) => this.toSeg(d, fr.W)));
      assigned = this.assign(dets, seg);
    }
    // Position dieses Bilds gilt als sicher: ausgerichtet oder kaum bewegt seitdem
    const trusted = !!pose || fix === 'drift' || since < this.opts.freeTravel;

    for (const [di, inst] of assigned) {
      this.updateInstance(inst, dets[di]);
      if (trusted) inst.anchoredHits++;
    }
    const seen = [...assigned.values()];
    dets.forEach((d, di) => {
      if (assigned.has(di)) return;
      const inst = this.createInstance(d, seg);
      inst.anchoredHits = trusted ? 1 : 0;
      inst.bornTravel = travel;
      seen.push(inst);
    });
    // Merken, welche Instanzen gleichzeitig zu sehen waren: die sind sicher verschieden
    for (const a of seen) for (const b of seen) if (a !== b && a.name === b.name) a.coSeen.add(b.id);
    this.mergeSplitInstances(seg);

    if (!this.segments.get(seg).merged) this.tryRelocalize(seg);
    return { used: true, corrected: !!pose?.corr || fix === 'drift', relocalized: !!pose?.global, drift: fix };
  }

  // Projektion einer Instanz ins Bild (Tracking-Koordinaten) über W⁻¹
  project(inst, inv) {
    const [x, y] = applyH(inv, inst.x, inst.y);
    return { x, y, unit: inst.unit * localScale(inv, inst.x, inst.y) };
  }

  // Bekannte Karten, deren Titel laut Kameraposition sicher im Bild liegt, an
  // deren Stelle aber keine Textzeile erkannt wurde: miss++ (sonst 0).
  // missNow markiert die Leerstellen dieses Bilds.
  checkMisses(seg, W, view) {
    for (const i of this.instances) i.missNow = false;
    if (!view?.lines?.length || !view.width || !view.height) return;
    const inv = matInv(W);
    if (!inv) return;
    const o = this.opts;
    for (const i of this.instances) {
      if (i.seg !== seg || !i.confirmed) continue;
      const p = this.project(i, inv);
      const u = p.unit;
      if (p.x < o.missMarginX * u || p.x > view.width - o.missMarginX * u) continue;
      if (p.y < o.missMarginY * u || p.y > view.height - o.missMarginY * u) continue;
      const h = u / CARD_WIDTH_PER_TITLE_HEIGHT;
      const there = view.lines.some(([cx, cy, lh]) => lh > 0.5 * h && lh < 2 * h && Math.hypot(cx - p.x, cy - p.y) < o.missRadius * u);
      if (there) i.miss = 0;
      else {
        i.miss = (i.miss || 0) + 1;
        i.missNow = true;
      }
    }
  }

  // Eine Karte, die an ihrer Stelle nachweislich fehlt (Leerstelle), und eine
  // gleichnamige Erkennung in der Nähe sind dieselbe Karte. Die Erkennung ist
  // nicht zugeordnet oder gehört zu einem jungen Phantom, das seit dem letzten
  // Sehen der alten Karte entstanden ist.
  //  - Keine andere Karte bestätigt die Kameraposition: Drift. Die Position
  //    wird verschoben, bis die Erkennung auf der alten Karte liegt.
  //  - Andere Karten bestätigen die Position und die Stelle ist wiederholt
  //    leer: Die Karte wurde verschoben und zieht um.
  // Rückgabe: 'drift', 'moved' oder null
  driftFix(dets, assigned, seg, since, travel) {
    const o = this.opts;
    const missing = this.instances.filter((i) => i.seg === seg && i.missNow && i.confirmed);
    if (!missing.length) return null;
    const limit = Math.min(o.driftMax, Math.max(o.driftMin, o.refineBase + o.globalRate * since));
    const strong = dets.filter((d) => this.isStrong(d));
    const nameCount = strong.reduce((m, d) => m.set(d.name, (m.get(d.name) || 0) + 1), new Map());
    const pairs = [];
    dets.forEach((d, di) => {
      if (!this.isStrong(d) || nameCount.get(d.name) !== 1) return;
      const near = missing.filter((A) => A.name === d.name && Math.hypot(A.x - d.x, A.y - d.y) < limit * A.unit);
      if (near.length !== 1) return;
      const A = near[0];
      const B = assigned.get(di) || null;
      if (B === A) return;
      if (B && (B.hits > o.driftYoungHits || B.bornFrame <= A.lastFrame || B.coSeen.has(A.id) || A.coSeen.has(B.id))) return;
      pairs.push({ di, d, A, B });
    });
    if (!pairs.length) return null;
    // Bestätigen andere (schon länger bekannte) Karten die Kameraposition?
    const involved = new Set(pairs.flatMap((p) => [p.A, p.B]));
    const lastSeen = Math.max(...pairs.map((p) => p.A.lastFrame));
    const poseOk = [...assigned].some(([di, inst]) => {
      if (involved.has(inst) || inst.hits < 2 || inst.bornFrame > lastSeen) return false;
      return Math.hypot(inst.x - dets[di].x, inst.y - dets[di].y) < o.poseEvidence * inst.unit;
    });
    if (!poseOk) {
      // Drift: alle Paare müssen dieselbe Verschiebung zeigen
      const t = pairs.map((p) => [p.A.x - p.d.x, p.A.y - p.d.y]);
      const mx = t.reduce((s, v) => s + v[0], 0) / t.length, my = t.reduce((s, v) => s + v[1], 0) / t.length;
      if (t.some(([x, y]) => Math.hypot(x - mx, y - my) > 0.3 * pairs[0].A.unit)) return null;
      const S = [1, 0, mx, 0, 1, my, 0, 0, 1];
      // keine andere Erkennung darf dabei auf einer anderen Karte landen
      const others = strong.filter((d) => !pairs.some((p) => p.d === d));
      const known = this.instances.filter((i) => i.seg === seg && i.confirmed && !involved.has(i));
      if (others.length && this.conflicts(S, others, known)) return null;
      this.stats.driftFixes++;
      this.applyCorrection(seg, S, travel);
      this.anchorTravel = Math.max(this.anchorTravel, travel);
      for (const p of pairs) this.adopt(p.A, p.B);
      return 'drift';
    }
    // Position stimmt: Karte verschoben (nur bei wiederholter Leerstelle)
    let moved = false;
    for (const p of pairs) {
      if (p.A.miss < o.staleMisses) continue;
      p.A.x = p.d.x;
      p.A.y = p.d.y;
      this.adopt(p.A, p.B);
      this.stats.moved++;
      moved = true;
    }
    return moved ? 'moved' : null;
  }

  // Phantom B (falls noch vorhanden) in die alte Karte A aufnehmen
  adopt(A, B) {
    A.miss = 0;
    A.missNow = false;
    if (!B || !this.instances.includes(B)) return;
    this.absorb(A, B);
    this.instances = this.instances.filter((i) => i !== B);
    this.stats.merged++;
  }

  toSeg(d, W) {
    const [x, y] = applyH(W, d.rect.cx, d.rect.cy);
    const s = localScale(W, d.rect.cx, d.rect.cy);
    // Leserichtung des Titels im Segment (Karte auf dem Kopf: +π)
    let theta = null;
    if (Number.isFinite(d.rect.angle)) {
      const [x1, y1] = applyH(W, d.rect.cx + Math.cos(d.rect.angle) * 10, d.rect.cy + Math.sin(d.rect.angle) * 10);
      theta = Math.atan2(y1 - y, x1 - x);
    }
    return { ...d, x, y, theta, unit: Math.max(1, d.rect.h * s * CARD_WIDTH_PER_TITLE_HEIGHT) };
  }

  isStrong(d) {
    return d.score >= 0.9 && d.conf >= 0.8;
  }

  // Mehrfach-Boxen für denselben Titel zusammenfassen
  nms(dets) {
    const sorted = dets.slice().sort((a, b) => b.score * b.conf - a.score * a.conf);
    const keep = [];
    for (const d of sorted) {
      const dup = keep.find((k) => {
        if (k.name !== d.name) return false;
        const r = (k.alias && d.alias && k.alias !== d.alias ? this.opts.altAliasRadius : this.opts.nmsRadius) * Math.max(k.unit, d.unit);
        return Math.hypot(k.x - d.x, k.y - d.y) < r;
      });
      if (!dup) keep.push(d);
    }
    return keep;
  }

  radiusFor(inst, d) {
    const alt = d.alias && !inst.aliases.has(d.alias);
    let r = (alt ? this.opts.altAliasRadius : this.opts.matchRadius) * Math.max(inst.unit, d.unit);
    // Eng beieinander liegende gleiche Karten (aufgefächert): Radius auf den
    // halben Abstand zur nächsten gleichnamigen Instanz begrenzen
    for (const o of this.instances) {
      if (o === inst || o.name !== inst.name || o.seg !== inst.seg) continue;
      r = Math.min(r, 0.5 * Math.hypot(o.x - inst.x, o.y - inst.y));
    }
    return r;
  }

  // Eins-zu-eins-Zuordnung Erkennung -> Instanz (gleicher Name, gleiches Segment, nah genug)
  assign(dets, seg, radiusScale = 1) {
    const pairs = [];
    dets.forEach((d, di) => {
      for (const inst of this.instances) {
        if (inst.seg !== seg || inst.name !== d.name) continue;
        const dist = Math.hypot(inst.x - d.x, inst.y - d.y);
        if (dist < this.radiusFor(inst, d) * radiusScale) pairs.push([dist / inst.unit, di, inst]);
      }
    });
    pairs.sort((a, b) => a[0] - b[0]);
    const usedD = new Map();
    const usedI = new Set();
    for (const [, di, inst] of pairs) {
      if (usedD.has(di) || usedI.has(inst)) continue;
      usedD.set(di, inst);
      usedI.add(inst);
    }
    return usedD;
  }

  // Kameraposition dieses Bilds über bekannte Karten prüfen.
  // Rückgabe: null (keine Aussage möglich), {corr: null} (Position stimmt) oder
  // {corr: S, global} (S verschiebt Segmentkoordinaten an die richtige Stelle)
  refinePose(dets, seg, since) {
    const lms = this.instances.filter((i) => i.seg === seg && i.confirmed && i.hits >= 2);
    if (lms.length < 2) return null;
    const strong = dets.filter((d) => this.isStrong(d));
    const o = this.opts;

    // Erkennung -> eindeutige Landmarke gleichen Namens im Radius; RANSAC über die Paare
    const fit = (radius, landmarks, accept = () => true) => {
      const src = [], dst = [], units = [], names = [];
      const used = new Set();
      for (const d of strong) {
        if (!accept(d)) continue;
        const c = landmarks.filter((i) => i.name === d.name && Math.hypot(i.x - d.x, i.y - d.y) < radius * i.unit);
        if (c.length !== 1 || used.has(c[0])) continue; // nur eindeutige Zuordnungen
        used.add(c[0]);
        src.push([d.x, d.y]);
        dst.push([c[0].x, c[0].y]);
        units.push(c[0].unit);
        names.push(d.name);
      }
      if (src.length < 2) return null;
      const unit = units.reduce((a, b) => a + b, 0) / units.length;
      const r = ransacSimilarity(src, dst, { threshold: 0.3 * unit });
      if (!r) return null;
      const S = r.matrix;
      // Drift ändert Maßstab und Drehung nur wenig
      const scale = Math.hypot(S[0], S[3]);
      if (scale < 0.8 || scale > 1.25 || Math.abs(Math.atan2(S[3], S[0])) > 0.3) return null;
      const err = r.inliers.reduce((sum, k) => sum + Math.hypot(src[k][0] - dst[k][0], src[k][1] - dst[k][1]), 0) / r.inliers.length / unit;
      return { S, inliers: r.inliers.length, names: new Set(r.inliers.map((k) => names[k])).size, err };
    };

    // Kleine Korrektur
    const R = Math.min(o.refineMax, o.refineBase + o.refineRate * since);
    const local = fit(R, lms);
    if (local) {
      // nur anwenden, wenn die Abweichung spürbar ist (sonst rauscht es nur)
      return { corr: local.err > 0.08 ? local.S : null };
    }

    // Nur eine bekannte Karte im Bild (Nahaufnahme): kleine Verschiebung.
    // Eindeutig muss sie sein (Name einmal im Bild, keine gleichnamige Karte
    // im doppelten Radius), und die Abweichung höchstens matchRadius: Größere
    // Sprünge mit nur einer Karte braucht einen Beleg (Leerstelle, s. driftFix).
    const one = this.singleLandmark(strong, lms, R);
    if (one) return one;

    // Große Neuausrichtung: bekannte Karten liegen deutlich woanders.
    // Nur eindeutige Karten: Name genau einmal im Bild und genau einmal sicher verortet
    const G = o.refineBase + o.globalRate * since;
    if (G <= R) return null;
    const secure = lms.filter((i) => i.anchoredHits >= 1);
    const countBy = (list) => list.reduce((m, x) => m.set(x.name, (m.get(x.name) || 0) + 1), new Map());
    const inFrame = countBy(strong);
    const known = countBy(this.instances.filter((i) => i.seg === seg && i.anchoredHits >= 1));
    const unique = (d) => !BASIC_LAND.test(d.name) && inFrame.get(d.name) === 1 && known.get(d.name) === 1;
    const g = fit(G, secure, unique);
    if (g && g.inliers >= o.globalMin && g.names >= o.globalMin && !this.conflicts(g.S, strong, secure)) return { corr: g.S, global: true };
    return null;
  }

  singleLandmark(strong, lms, R) {
    const o = this.opts;
    let pair = null;
    for (const d of strong) {
      if (strong.some((e) => e !== d && e.name === d.name)) continue;
      const near = lms.filter((i) => i.name === d.name && Math.hypot(i.x - d.x, i.y - d.y) < 2 * R * i.unit);
      if (near.length !== 1) continue;
      const L = near[0];
      const dist = Math.hypot(L.x - d.x, L.y - d.y);
      if (dist >= o.matchRadius * L.unit) continue;
      if (pair) return null; // zwei Paare, aber kein gemeinsamer Fit: keine Aussage
      pair = { d, L, err: dist / L.unit };
    }
    if (!pair) return null;
    if (pair.err <= 0.08) return { corr: null };
    const S = [1, 0, pair.L.x - pair.d.x, 0, 1, pair.L.y - pair.d.y, 0, 0, 1];
    if (this.conflicts(S, strong.filter((d) => d !== pair.d), lms)) return null;
    return { corr: S };
  }

  // Korrektur S (Segmentkoordinaten) übernehmen
  applyCorrection(seg, S, travel) {
    this.stats.corrections++;
    // Alle Bilder des Segments, damit die nachfolgenden Bilder (die aus diesen
    // weitergerechnet werden) die Korrektur behalten
    for (const f of this.frames.values()) if (f.seg === seg) f.W = matMul(S, f.W);
    if (this.prevTrack?.seg === seg) this.prevTrack.c = applyH(S, ...this.prevTrack.c);

    // Seit der letzten Ausrichtung angelegte Karten lagen mit falscher Position:
    // Phantome bekannter Karten verschmelzen, den Rest anteilig mitverschieben
    const secure = this.instances.filter((i) => i.seg === seg && i.anchoredHits >= 1);
    const span = travel - this.anchorTravel;
    const rot = Math.atan2(S[3], S[0]);
    for (const p of this.instances.filter((i) => i.seg === seg && !(i.anchoredHits >= 1))) {
      const [sx, sy] = applyH(S, p.x, p.y);
      const target = secure
        .filter((q) => q.name === p.name && !q.coSeen.has(p.id) && !p.coSeen.has(q.id))
        .map((q) => [Math.hypot(q.x - sx, q.y - sy), q])
        .filter(([dist, q]) => dist < this.opts.matchRadius * Math.max(p.unit, q.unit))
        .sort((a, b) => a[0] - b[0])[0]?.[1];
      if (target) {
        rotateTheta(p, rot);
        this.absorb(target, p);
        this.instances = this.instances.filter((i) => i !== p);
        this.stats.merged++;
        continue;
      }
      const f = span > 1e-6 ? Math.min(1, Math.max(0, ((p.bornTravel ?? travel) - this.anchorTravel) / span)) : 1;
      p.x += f * (sx - p.x);
      p.y += f * (sy - p.y);
      rotateTheta(p, f * rot);
    }
  }

  // Instanz `drop` in `keep` aufgehen lassen
  absorb(keep, drop) {
    keep.hits += drop.hits;
    keep.anchoredHits = (keep.anchoredHits || 0) + (drop.anchoredHits || 0);
    keep.confirmed = keep.confirmed || drop.confirmed;
    keep.bestScore = Math.max(keep.bestScore, drop.bestScore);
    keep.lastFrame = Math.max(keep.lastFrame, drop.lastFrame);
    for (const x of drop.aliases) keep.aliases.add(x);
    for (const x of drop.coSeen) keep.coSeen.add(x);
    keep.tc += drop.tc;
    keep.ts += drop.ts;
    keep.tn += drop.tn;
  }

  createInstance(d, seg) {
    // Ein weiteres Exemplar eines schon bekannten Namens erst nach zwei
    // Lesungen zählen (könnte noch eine falsch verortete bekannte Karte sein)
    const known = this.instances.some((i) => i.seg === seg && i.name === d.name && i.confirmed);
    const inst = {
      id: this.nextId++,
      name: d.name,
      aliases: new Set(d.alias ? [d.alias] : []),
      seg,
      x: d.x,
      y: d.y,
      unit: d.unit,
      hits: 1,
      confirmed: !known && d.score >= this.opts.instantConfirmScore && d.conf >= this.opts.instantConfirmConf && this.opts.confirmHits <= 2,
      lastFrame: this.frameCounter,
      bornFrame: this.frameCounter,
      miss: 0,
      missNow: false,
      bestScore: d.score,
      coSeen: new Set(),
      anchoredHits: 1, // Treffer in Bildern mit sicherer Position (setzt onDetections)
      bornTravel: this.travel,
      // Leserichtung als Summe von Einheitsvektoren (Kreismittel, s. thetaOf)
      tc: d.theta == null ? 0 : Math.cos(d.theta),
      ts: d.theta == null ? 0 : Math.sin(d.theta),
      tn: d.theta == null ? 0 : 1,
    };
    if (this.opts.confirmHits <= 1) inst.confirmed = true;
    this.instances.push(inst);
    return inst;
  }

  // Zwei gleichnamige Instanzen, die nah beieinander liegen und nie gleichzeitig
  // gesehen wurden, sind sehr wahrscheinlich dieselbe Karte (Aufspaltung durch Drift)
  mergeSplitInstances(seg) {
    const list = this.instances.filter((i) => i.seg === seg);
    for (let a = 0; a < list.length; a++)
      for (let b = a + 1; b < list.length; b++) {
        const A = list[a], B = list[b];
        if (A.name !== B.name || A.coSeen.has(B.id) || B.coSeen.has(A.id)) continue;
        if (Math.hypot(A.x - B.x, A.y - B.y) > 0.35 * Math.max(A.unit, B.unit)) continue;
        const keep = A.hits >= B.hits ? A : B, drop = keep === A ? B : A;
        this.absorb(keep, drop);
        this.instances = this.instances.filter((i) => i !== drop);
        return this.mergeSplitInstances(seg);
      }
  }

  updateInstance(inst, d) {
    const w = 1 / (inst.hits + 1);
    inst.x += (d.x - inst.x) * w;
    inst.y += (d.y - inst.y) * w;
    inst.unit += (d.unit - inst.unit) * w;
    if (d.theta != null) {
      inst.tc += Math.cos(d.theta);
      inst.ts += Math.sin(d.theta);
      inst.tn++;
    }
    inst.hits++;
    if (d.alias) inst.aliases.add(d.alias);
    inst.lastFrame = this.frameCounter;
    inst.miss = 0;
    inst.missNow = false;
    inst.bestScore = Math.max(inst.bestScore, d.score);
    if (inst.hits >= this.opts.confirmHits) inst.confirmed = true;
  }

  // Karten aus `from` nach Transformation S gegen `to` prüfen: Wie viele
  // landen auf einer Karte anderen Namens (Widerspruch), wie viele auf einer
  // gleichnamigen (Bestätigung)? Nur einzeln liegende Karten zählen
  // (aufgefächerte liegen absichtlich eng beieinander); mit `solidOnly` nur
  // mehrfach gelesene. `from` darf auch Erkennungen enthalten.
  evidence(S, from, to, solidOnly = false) {
    const o = this.opts;
    const solid = (q) => !solidOnly || (q.hits ?? 2) >= 2;
    const isolated = (q, list) => !list.some((p) => p !== q && Math.hypot(p.x - q.x, p.y - q.y) < o.isolationRadius * Math.max(p.unit, q.unit));
    let conflict = 0, support = 0;
    for (const q of from) {
      if (!solid(q) || !isolated(q, from)) continue;
      const [x, y] = applyH(S, q.x, q.y);
      let same = false, other = false;
      for (const w of to) {
        if (!solid(w) || Math.hypot(w.x - x, w.y - y) >= o.conflictRadius * w.unit) continue;
        if (w.name === q.name) same = true;
        else if (isolated(w, to)) other = true;
      }
      if (same) support++;
      else if (other) conflict++;
    }
    return { conflict, support };
  }

  conflicts(S, from, to) {
    return this.evidence(S, from, to).conflict;
  }

  // Karte a (Segment, nicht eingefügt) ist nachweislich keine der
  // gleichnamigen Weltkarten: Legt man sie auf jede davon, landen jedes Mal
  // mehr ihrer Nachbarn auf anderen Karten als auf gleichnamigen (ein
  // einzelner Lesefehler neben passenden Nachbarn widerlegt also nichts).
  provenDistinct(a, segList, world) {
    // einmalige Lesungen können Lesefehler sein: nur mehrfach gelesene
    // Karten vergleichen (s. counts)
    if (a.hits < this.opts.distinctHits) return false;
    const twins = world.filter((b) => b.name === a.name && b.hits >= this.opts.distinctHits);
    const others = segList.filter((q) => q !== a);
    if (!twins.length || !others.length) return false;
    for (const b of twins) {
      const S = pairTransform(a, b);
      if (!S) return false;
      const { conflict, support } = this.evidence(S, others, world, true);
      if (conflict <= support) return false;
    }
    return true;
  }

  tryRelocalize(seg) {
    const segInst = this.instances.filter((i) => i.seg === seg && i.confirmed);
    const world = this.instances.filter((i) => this.segments.get(i.seg)?.merged && i.confirmed);
    if (segInst.length < this.opts.relocalizeMin || !world.length) return false;
    const src = [], dst = [], names = [], ratios = [], turns = [];
    const nameCount = (list, n) => list.filter((i) => i.name === n).length;
    let ambiguous = false;
    for (const a of segInst)
      for (const b of world)
        if (a.name === b.name) {
          src.push([a.x, a.y]);
          dst.push([b.x, b.y]);
          names.push(a.name);
          ratios.push(b.unit / a.unit);
          const ta = thetaOf(a), tb = thetaOf(b);
          turns.push(ta === null || tb === null ? null : tb - ta);
          if (nameCount(segInst, a.name) > 1 || nameCount(world, a.name) > 1) ambiguous = true;
        }
    if (src.length < this.opts.relocalizeMin) return false;
    const unit = world.reduce((s, i) => s + i.unit, 0) / world.length;
    const r = ransacSimilarity(src, dst, { threshold: 0.4 * unit });
    if (!r) return false;
    const inl = r.inliers;
    const distinct = new Set(inl.map((k) => names[k]));
    // Bei doppelten Namen braucht es mehr Bestätigung (sonst falsche Zuordnung möglich)
    const need = ambiguous ? this.opts.relocalizeMin + 1 : this.opts.relocalizeMin;
    if (inl.length < need || distinct.size < this.opts.relocalizeMin) return false;
    // Aus zwei Punktpaaren passt immer eine Transformation: Maßstab und
    // Drehung müssen deshalb zu den Kartengrößen und Leserichtungen passen
    const scale = Math.hypot(r.matrix[0], r.matrix[3]);
    const expect = inl.reduce((s, k) => s + ratios[k], 0) / inl.length;
    if (Math.abs(scale - expect) / expect > this.opts.relocalizeScaleTol) return false;
    const t = inl.map((k) => turns[k]).filter((x) => x !== null);
    if (t.length) {
      const turn = Math.atan2(t.reduce((s, x) => s + Math.sin(x), 0), t.reduce((s, x) => s + Math.cos(x), 0));
      if (Math.abs(wrap(Math.atan2(r.matrix[3], r.matrix[0]) - turn)) > this.opts.relocalizeAngleTol) return false;
    }
    // Keine Karte darf dabei auf einer anderen landen
    if (this.conflicts(r.matrix, segInst, world)) return false;
    this.mergeSegment(seg, r.matrix);
    return true;
  }

  mergeSegment(seg, S) {
    const segInfo = this.segments.get(seg);
    segInfo.merged = true;
    segInfo.toWorld = S;
    const scale = Math.hypot(S[0], S[3]);
    const rot = Math.atan2(S[3], S[0]);
    const moving = this.instances.filter((i) => i.seg === seg);
    this.instances = this.instances.filter((i) => i.seg !== seg);
    for (const inst of moving) {
      const [x, y] = applyH(S, inst.x, inst.y);
      rotateTheta(inst, rot);
      const d = { name: inst.name, alias: [...inst.aliases][0], x, y, unit: inst.unit * scale, score: inst.bestScore, conf: 1 };
      const worldSame = this.instances.filter((i) => this.segments.get(i.seg)?.merged && i.name === inst.name);
      const target = worldSame
        .map((i) => [Math.hypot(i.x - x, i.y - y), i])
        .filter(([dist, i]) => dist < this.radiusFor(i, d))
        .sort((a, b) => a[0] - b[0])[0]?.[1];
      if (target) {
        this.absorb(target, inst);
      } else {
        Object.assign(inst, { x, y, unit: inst.unit * scale, seg: 0 });
        this.instances.push(inst);
      }
    }
    // Frames dieses Segments in Weltkoordinaten umrechnen
    for (const fr of this.frames.values()) {
      if (fr.seg === seg) {
        fr.W = matMul(S, fr.W);
        fr.seg = 0;
      }
    }
    if (this.prevTrack?.seg === seg) this.prevTrack = { seg: 0, c: applyH(S, ...this.prevTrack.c) };
    // Instanzen in Segment 0 normalisieren
    for (const i of this.instances) if (this.segments.get(i.seg)?.merged) i.seg = 0;
    this.segments.delete(seg);
  }

  // ---------- Ergebnis ----------

  // Anzahl pro Name: Welt-Instanzen; nicht eingefügte Segmente zählen per
  // Maximum (vermutlich dieselben Karten erneut gesehen); Untergrenze: maximal
  // gleichzeitig sichtbar.
  counts() {
    const world = [];
    const loose = new Map(); // nicht eingefügte Segmente: seg -> Instanzen
    for (const i of this.instances) {
      if (!i.confirmed) continue;
      if (this.segments.get(i.seg)?.merged) world.push(i);
      else {
        if (!loose.has(i.seg)) loose.set(i.seg, []);
        loose.get(i.seg).push(i);
      }
    }
    const countBy = (list) => list.reduce((m, x) => m.set(x.name, (m.get(x.name) || 0) + 1), new Map());
    const inWorld = countBy(world);
    const out = new Map(inWorld);
    // Ein loses Segment kann dieselben Karten zeigen wie die Welt (oder wie
    // ein anderes loses Segment): Maximum statt Summe. Zusätzlich zählt, was
    // nachweislich nicht die gleichnamige Weltkarte ist.
    for (const list of loose.values())
      for (const [n, c] of countBy(list)) {
        let best = Math.max(out.get(n) || 0, c);
        const w = world.filter((b) => b.name === n && b.hits >= this.opts.distinctHits).length;
        if (w) best = Math.max(best, w + list.filter((a) => a.name === n && this.provenDistinct(a, list, world)).length);
        out.set(n, best);
      }
    for (const [n, c] of this.maxSimultaneous) if (out.has(n) || c >= 2) out.set(n, Math.max(out.get(n) || 0, c));
    return out;
  }

  // Für das Overlay: Instanzen des aktuellen Segments mit Bildposition im Frame
  visibleInstances(frameId) {
    const fr = this.frames.get(frameId);
    if (!fr) return [];
    const inv = matInv(fr.W);
    if (!inv) return [];
    const worldNames = new Map();
    for (const i of this.instances) if (i.seg === 0 && i.confirmed) worldNames.set(i.name, true);
    return this.instances
      .filter((i) => i.seg === fr.seg)
      .map((i) => {
        const [x, y] = applyH(inv, i.x, i.y);
        const s = localScale(inv, i.x, i.y);
        const provisional = !this.segments.get(i.seg)?.merged && worldNames.has(i.name);
        const stale = (i.miss || 0) >= this.opts.staleMisses;
        return { id: i.id, name: i.name, x, y, unit: i.unit * s, confirmed: i.confirmed, provisional, stale };
      });
  }

  // Kreise (Tracking-Koordinaten), deren Titel nicht erneut gelesen werden müssen
  skipRegions(frameId, minHits = 4) {
    return this.visibleInstances(frameId)
      .filter((v) => {
        if (!v.confirmed || v.provisional) return false;
        const i = this.instances.find((q) => q.id === v.id);
        return i?.hits >= minHits && !i.miss; // nach einer Leerstelle wieder lesen
      })
      .map((v) => ({ cx: v.x, cy: v.y, r: v.unit * 0.25 }));
  }

  get segmentCount() {
    return this.segments.size;
  }
}

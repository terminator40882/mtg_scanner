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

// Bewegung zum Bezugsbild, die keine Handbewegung sein kann: große Drehung
// (auch 180°-Verwechslung), gespiegelt, extremer Maßstabssprung oder starke
// Perspektive. Kommt vor, wenn das Tracking zwei unzusammenhängende Bilder
// verknüpft; wird wie ein Abriss behandelt (neues Segment, Wiedereinfügen
// über Karten). Zweite Absicherung, der Vision-Worker prüft enger.
export function plausibleStep(H, w = 640, h = 360) {
  const det = H[0] * H[4] - H[1] * H[3];
  const rot = Math.atan2(H[3] - H[1], H[0] + H[4]);
  const persp = (Math.abs(H[6]) + Math.abs(H[7])) * Math.max(w, h);
  return H[0] + H[4] > 0 && Math.abs(rot) <= 0.6 && det >= 0.2 && det <= 5 && persp <= 0.5;
}

// Liegt (x, y) dort, wo auf der Karte mit dem Titel t die Typzeile endet
// ("Basic Land — Forest")? t: {x, y, unit}, theta: Leserichtung des Titels.
// Gerechnet in Kartenbreiten: 0,15–0,8 rechts vom Titel (innerhalb der
// Karte), 0,55–1,38 tiefer (normaler Rahmen ~0,7, Vollbild ~1,3). Die schräg
// anliegende gleiche Karte (~1 Breite rechts, ~1,4 tiefer) liegt außerhalb.
function inTypeLine(t, theta, x, y) {
  if (theta == null) return false;
  const c = Math.cos(theta), s = Math.sin(theta);
  const dx = x - t.x, dy = y - t.y;
  const u = (dx * c + dy * s) / t.unit, v = (-dx * s + dy * c) / t.unit;
  return u >= 0.15 && u <= 0.8 && v >= 0.55 && v <= 1.38;
}

// Gefährdete Namen am Ende der Typzeile einer gleichnamigen Karte. items:
// {name, x, y, risky}; theta(item): Leserichtung. Von oben nach unten
// (senkrecht zur mittleren Leserichtung) geprüft: Ein Echo wirft selbst keins,
// sonst fiele die nächste gleiche Karte schräg darunter weg. extra(item):
// zusätzlich Echo (z. B. einer schon bekannten Karte). Rückgabe: Set der Echos.
function typeLineEchoes(items, theta, extra = () => false) {
  const out = new Set();
  if (!items.some((d) => d.risky)) return out;
  let sc = 0, ss = 0;
  for (const d of items) {
    const t = theta(d);
    if (t != null) (sc += Math.cos(t)), (ss += Math.sin(t));
  }
  const m = Math.atan2(ss, sc), c = Math.cos(m), s = Math.sin(m);
  const down = (d) => -d.x * s + d.y * c;
  const done = [];
  for (const d of [...items].sort((a, b) => down(a) - down(b))) {
    if (d.risky && (done.some((t) => !out.has(t) && t.name === d.name && inTypeLine(t, theta(t), d.x, d.y)) || extra(d))) out.add(d);
    done.push(d);
  }
  return out;
}

// Name, der auch im Regeltext, in Typzeilen oder Zuschreibungen vorkommt, ohne
// Nachweis, dass er hier als Titel steht (Typzeile darunter, Fächer): legt
// keine Karte an und zählt nicht als gleichzeitig gesehen
const unproven = (d) => !!d.risky && !d.layout;

export class SpreadCounter {
  constructor(opts = {}) {
    this.opts = {
      matchRadius: 0.6, // in Kartenbreiten
      altAliasRadius: 1.2, // Split-Karten: zwei Titel auf einer Karte
      nmsRadius: 0.2,
      sameLineAlong: 0.8, // gleicher Name auf derselben Zeile so nah: dieselbe Karte
      sameLinePerp: 0.2,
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
      misreadRatio: 3, // andere Karte am selben Platz so viel öfter gelesen: Lesefehler
      nearestRatio: 0.5, // Reihen gleicher Karten: nächste Landmarke, wenn so viel näher als die zweite
      weakTravel: 1.0, // ... das bestätigt die Position nur nach so wenig Weg seit der letzten Bestätigung
      bigShift: 0.5, // größere Korrektur (Kartenbreiten) nur über eine Karte, die es nur einmal gibt
      shockMin: 0.4, // Sprung im Tracking: so weit (Kartenbreiten) in einem Bild ...
      shockRatio: 5, // ... und so viel weiter als die Bewegung davor
      shockTravel: 30, // so lange (Weg) bleibt die Gegenhypothese "kein Sprung" offen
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
    this.prevTrack = null; // {seg, c}: Bildmitte und -ecken des letzten Tracking-Bilds
    this.stats = { corrections: 0, relocalized: 0, merged: 0, unjumped: 0 };
    this.steps = []; // letzte Bewegungen je Bild (Kartenbreiten)
    this.shock = null; // offener Tracking-Sprung: {id, seg, a, b, travel}
    this.shockId = 0;
  }

  // ---------- Tracking ----------

  newSegment() {
    this.seg++;
    // Segment 0 ist die Welt
    this.segments.set(this.seg, { merged: this.seg === 0, toWorld: this.seg === 0 ? IDENTITY : null });
    this.anchorTravel = this.travel; // neues Koordinatensystem: Position per Definition sicher
    this.shock = null;
    return this.seg;
  }

  // Vom Vision-Worker: H bildet Punkte im Referenz-Frame refId auf Punkte im
  // Frame id ab (Tracking-Koordinaten). reset = neues Segment.
  // width/height: Größe des Tracking-Bilds (für die Bildmitte)
  onTrack({ id, refId, H, reset, width = 640, height = 360 }) {
    let entry = null;
    if (H && !reset && !plausibleStep(H, width, height)) {
      H = null;
      reset = true;
    }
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
    // Kamerafahrt mitschreiben: mittlere Bewegung von Bildmitte und -ecken auf
    // dem Tisch (so zählen auch Drehen und Zoomen als Weg, nicht nur Schieben)
    const c = [[width / 2, height / 2], [0, 0], [width, 0], [width, height], [0, height]].map(([x, y]) => applyH(entry.W, x, y));
    if (!reset && this.prevTrack?.seg === entry.seg) {
      const moved = c.reduce((sum, p, k) => sum + Math.hypot(p[0] - this.prevTrack.c[k][0], p[1] - this.prevTrack.c[k][1]), 0) / c.length;
      const step = moved / this.typicalUnit(entry.seg);
      this.travel += step;
      // Noch keine Karte im Segment: nichts, woran sich die Position irren könnte
      if (!this.instances.some((i) => i.seg === entry.seg)) this.anchorTravel = this.travel;
      // Plötzlicher Sprung, viel größer als die Bewegung davor: Das Tracking
      // hat sich womöglich verhakt (z. B. um eine Karte versetzt in einer Reihe
      // gleicher Länder). Die Gegenhypothese "kein Sprung" bleibt offen, bis
      // Erkennungen zwischen beiden entscheiden.
      const med = this.steps.length >= 3 ? this.steps.slice().sort((a, b) => a - b)[this.steps.length >> 1] : 0;
      if (step > this.opts.shockMin && step > this.opts.shockRatio * med && this.instances.some((i) => i.seg === entry.seg && i.confirmed)) {
        this.shock = { id: ++this.shockId, seg: entry.seg, a: this.prevTrack.W, b: entry.W, travel: this.travel };
      } else {
        this.steps.push(step);
        if (this.steps.length > 8) this.steps.shift();
      }
    }
    this.prevTrack = { seg: entry.seg, c, W: entry.W };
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
  onDetections(frameId, detections) {
    const fr = this.frames.get(frameId);
    if (!fr) return { used: false, reason: 'untracked' };
    this.frameCounter++;
    const seg = fr.seg;

    // Weltpositionen berechnen (k: Index der Erkennung). Gefährdeter Name am
    // Ende der Typzeile einer gleichnamigen Karte ("Basic Land — Forest" unter
    // "Forest", im selben Bild oder schon bekannt): keine eigene Karte, auch
    // kein Anhaltspunkt für die Ausrichtung. Was in der eigentlichen Lage ein
    // Echo ist, bleibt es in jeder Gegenhypothese (dort landete es womöglich
    // auf einem Titel).
    const known = this.titles(seg);
    const echoK = new Set();
    const place = (W) => {
      const list = this.nms(detections.map((d, k) => ({ ...this.toSeg(d, W), k })));
      const echo = typeLineEchoes(list, (d) => d.theta, (d) => echoK.has(d.k) || known.some((b) => b.name === d.name && inTypeLine(b, thetaOf(b), d.x, d.y)));
      for (const d of echo) echoK.add(d.k);
      return list.filter((d) => !echo.has(d));
    };
    let dets = place(fr.W);

    // Maximal gleichzeitig sichtbar (Untergrenze für die Anzahl)
    const perName = new Map();
    for (const d of dets) if (this.isStrong(d) && !unproven(d)) perName.set(d.name, (perName.get(d.name) || 0) + 1);
    for (const [n, c] of perName) if (c > (this.maxSimultaneous.get(n) || 0)) this.maxSimultaneous.set(n, c);

    // Neu ausrichten: bekannte Karten ziehen die Kameraposition gerade
    const travel = fr.travel ?? this.travel;
    // Offener Tracking-Sprung: passt "kein Sprung" besser, wird er zurückgenommen.
    // Unentschieden werden Karten, die es nur mit Sprung neu gäbe, nicht angelegt.
    const hold = this.checkShock(seg, fr, travel, dets, place);
    if (hold === true) dets = place(fr.W);
    const since = Math.max(0, travel - this.anchorTravel);
    const pose = this.refinePose(dets, seg, since);
    if (pose?.corr) {
      if (pose.global) this.stats.relocalized++;
      this.applyCorrection(seg, pose.corr, travel);
      dets = place(fr.W);
    }
    // Schwache Ausrichtung (nur über "nächste" gleiche Karten) bestätigt die
    // Position nur, wenn sie ohnehin kaum unsicher war (reine Drift-Pflege)
    const verified = !!pose && (!pose.weak || since < this.opts.weakTravel);
    const assigned = this.assign(dets, seg);
    if (verified) this.anchorTravel = Math.max(this.anchorTravel, travel);
    // Position dieses Bilds gilt als sicher: ausgerichtet oder kaum bewegt seitdem
    const trusted = verified || since < this.opts.freeTravel;

    for (const [di, inst] of assigned) {
      // Ohne Lage-Nachweis (womöglich Regeltext oder Typzeile derselben Karte):
      // bestätigt die Karte, verschiebt sie aber nicht
      this.updateInstance(inst, dets[di], unproven(dets[di]));
      if (trusted) inst.anchoredHits++;
    }
    const seen = [...assigned.values()];
    dets.forEach((d, di) => {
      if (assigned.has(di) || (hold instanceof Set && hold.has(d.k)) || unproven(d)) return;
      const inst = this.createInstance(d, seg);
      if (this.shock?.seg === seg && travel >= this.shock.travel) inst.shock = this.shock.id;
      inst.anchoredHits = trusted ? 1 : 0;
      inst.bornTravel = travel;
      seen.push(inst);
    });
    // Merken, welche Instanzen gleichzeitig zu sehen waren: die sind sicher verschieden
    for (const a of seen)
      for (const b of seen) {
        if (a === b) continue;
        if (a.name === b.name) a.coSeen.add(b.id);
        else a.together.add(b.id);
      }
    this.mergeSplitInstances(seg);

    if (!this.segments.get(seg).merged) this.tryRelocalize(seg);
    return { used: true, corrected: !!pose?.corr, relocalized: !!pose?.global };
  }

  // Gegenhypothese zu einem Tracking-Sprung prüfen. Rückgabe: true (Sprung
  // zurückgenommen), Set (Erkennungen, die nur mit Sprung neu wären: noch
  // nicht anlegen) oder null. Karten, die nach dem Sprung angelegt wurden,
  // tragen dessen Marke und wandern beim Zurücknehmen mit.
  checkShock(seg, fr, travel, dets, place) {
    const sh = this.shock;
    if (!sh || sh.seg !== seg || travel < sh.travel) return null;
    if (travel - sh.travel > this.opts.shockTravel) {
      this.shock = null;
      return null;
    }
    const U = matMul(sh.a, matInv(sh.b));
    const alt = place(matMul(U, fr.W));
    const mine = this.instances.filter((i) => i.seg === seg);
    const moved = mine.map((i) => (i.shock === sh.id ? { ...i, ...this.mapInstance(i, U) } : i));
    const judge = (list, insts) => {
      const a = this.assignTo(list, insts);
      const strong = list.map((d, i) => [d, i]).filter(([d]) => this.isStrong(d));
      const hit = strong.filter(([, i]) => a.has(i));
      const resid = hit.reduce((sum, [d, i]) => sum + Math.hypot(d.x - a.get(i).x, d.y - a.get(i).y) / a.get(i).unit, 0) / Math.max(1, hit.length);
      return { hit: hit.length, missing: strong.filter(([, i]) => !a.has(i)).map(([d]) => d.k), resid };
    };
    const cur = judge(dets, mine), alter = judge(alt, moved);
    if (!alter.missing.length && alter.hit >= 2 && (cur.missing.length || (cur.resid > 0.3 && alter.resid < 0.5 * cur.resid))) {
      this.undoShock(seg, U, sh);
      return true;
    }
    if (alter.missing.length) return null;
    return new Set(cur.missing);
  }

  // Lage einer Instanz nach einer Korrektur S
  mapInstance(i, S) {
    const [x, y] = applyH(S, i.x, i.y);
    const t = i.tn ? { tc: i.tc, ts: i.ts, tn: i.tn } : {};
    if (i.tn) {
      const rot = Math.atan2(S[3], S[0]);
      t.tc = i.tc * Math.cos(rot) - i.ts * Math.sin(rot);
      t.ts = i.tc * Math.sin(rot) + i.ts * Math.cos(rot);
    }
    return { x, y, unit: i.unit * Math.hypot(S[0], S[3]), ...t };
  }

  // Sprung zurücknehmen: Bilder seit dem Sprung und die seitdem angelegten
  // Karten an die richtige Stelle; was dabei auf einer bekannten Karte landet,
  // war ein Phantom
  undoShock(seg, U, sh) {
    this.shock = null;
    this.stats.unjumped++;
    for (const f of this.frames.values()) if (f.seg === seg && (f.travel ?? 0) >= sh.travel) f.W = matMul(U, f.W);
    if (this.prevTrack?.seg === seg) {
      this.prevTrack.c = this.prevTrack.c.map((p) => applyH(U, ...p));
      this.prevTrack.W = matMul(U, this.prevTrack.W);
    }
    const tagged = this.instances.filter((i) => i.seg === seg && i.shock === sh.id);
    for (const p of tagged) {
      Object.assign(p, this.mapInstance(p, U));
      delete p.shock;
      const target = this.instances
        .filter((q) => q !== p && q.seg === seg && q.name === p.name && !tagged.includes(q))
        .map((q) => [Math.hypot(q.x - p.x, q.y - p.y), q])
        .filter(([dist, q]) => dist < this.opts.conflictRadius * Math.max(p.unit, q.unit))
        .sort((a, b) => a[0] - b[0])[0]?.[1];
      if (target) {
        this.absorb(target, p);
        this.instances = this.instances.filter((i) => i !== p);
        this.stats.merged++;
      }
    }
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

  // Mehrfach-Boxen für denselben Titel zusammenfassen. Gleicher Name auf
  // derselben Zeile (versetzt in Leserichtung) ist derselbe Titel: zwei
  // Karten nebeneinander liegen mindestens eine Kartenbreite auseinander.
  nms(dets) {
    const sorted = dets.slice().sort((a, b) => b.score * b.conf - a.score * a.conf);
    const keep = [];
    for (const d of sorted) {
      const dup = keep.find((k) => {
        if (k.name !== d.name) return false;
        const unit = Math.max(k.unit, d.unit);
        const r = (k.alias && d.alias && k.alias !== d.alias ? this.opts.altAliasRadius : this.opts.nmsRadius) * unit;
        const dx = d.x - k.x, dy = d.y - k.y;
        if (Math.hypot(dx, dy) < r) return true;
        const t = k.theta ?? d.theta;
        if (t == null) return false;
        const along = Math.abs(dx * Math.cos(t) + dy * Math.sin(t)), perp = Math.abs(-dx * Math.sin(t) + dy * Math.cos(t));
        return along < this.opts.sameLineAlong * unit && perp < this.opts.sameLinePerp * unit;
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
    return this.assignTo(dets, this.instances.filter((i) => i.seg === seg), radiusScale);
  }

  assignTo(dets, instances, radiusScale = 1) {
    const pairs = [];
    dets.forEach((d, di) => {
      for (const inst of instances) {
        if (inst.name !== d.name) continue;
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
    // Landmarken: bestätigte Karten, keine Typzeilen-Echos
    const lms = this.titles(seg).filter((i) => i.hits >= 2);
    if (lms.length < 2) return null;
    const strong = dets.filter((d) => this.isStrong(d) && !unproven(d));
    const o = this.opts;

    // Erkennung -> eindeutige Landmarke gleichen Namens im Radius; RANSAC über die Paare
    const fit = (radius, landmarks, accept = () => true) => {
      const src = [], dst = [], units = [], names = [];
      const used = new Set();
      // Paare: Erkennung -> einzige Landmarke gleichen Namens im Radius. Gibt
      // es keine solche (nur Reihen gleicher Karten im Bild, z. B. Länder),
      // dann die nächste, wenn sie deutlich näher liegt als die zweitnächste.
      const unique = [], nearest = [];
      for (const d of strong) {
        if (!accept(d)) continue;
        const c = landmarks
          .filter((i) => i.name === d.name)
          .map((i) => [Math.hypot(i.x - d.x, i.y - d.y), i])
          .filter(([dist, i]) => dist < radius * i.unit)
          .sort((a, b) => a[0] - b[0]);
        if (c.length === 1) unique.push([d, c[0][1]]);
        else if (c.length > 1 && c[0][0] < o.nearestRatio * c[1][0]) nearest.push([d, c[0][1]]);
      }
      const byNearest = !unique.length;
      for (const [d, lm] of byNearest ? nearest : unique) {
        if (used.has(lm)) continue;
        used.add(lm);
        src.push([d.x, d.y]);
        dst.push([lm.x, lm.y]);
        units.push(lm.unit);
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
      // Nur über "nächste" Landmarken: das taugt für Drift, nicht für Sprünge
      if (byNearest && (err > 0.35 || Math.abs(scale - 1) > 0.1 || Math.abs(Math.atan2(S[3], S[0])) > 0.1)) return null;
      const inl = new Set(r.inliers.map((k) => names[k]));
      return { S, inliers: r.inliers.length, names: inl.size, err, weak: byNearest, distinct: [...inl].some(distinctive) };
    };
    // Eine Karte, die es nur einmal gibt: Nur sie belegt einen großen Versatz.
    // Reihen gleicher Länder (oder Playsets) sehen eine Reihe weiter genauso aus.
    const known = new Map();
    for (const i of lms) known.set(i.name, (known.get(i.name) || 0) + 1);
    const distinctive = (n) => !BASIC_LAND.test(n) && known.get(n) === 1;

    // Kleine Korrektur
    const R = Math.min(o.refineMax, o.refineBase + o.refineRate * since);
    const local = fit(R, lms);
    if (local && (local.err <= o.bigShift || local.distinct)) {
      // nur anwenden, wenn die Abweichung spürbar ist (sonst rauscht es nur).
      // Über "nächste" Landmarken: Drift korrigieren, aber die Position gilt
      // damit nicht als bestätigt (gleiche Karten nebeneinander sind mehrdeutig)
      return { corr: local.err > 0.08 ? local.S : null, weak: local.weak };
    }

    // Große Neuausrichtung: bekannte Karten liegen deutlich woanders.
    // Nur eindeutige Karten: Name genau einmal im Bild und genau einmal sicher verortet
    const G = o.refineBase + o.globalRate * since;
    if (G <= R) return null;
    const secure = lms.filter((i) => i.anchoredHits >= 1);
    const countBy = (list) => list.reduce((m, x) => m.set(x.name, (m.get(x.name) || 0) + 1), new Map());
    const inFrame = countBy(strong);
    const anchored = countBy(this.instances.filter((i) => i.seg === seg && i.anchoredHits >= 1));
    const unique = (d) => !BASIC_LAND.test(d.name) && inFrame.get(d.name) === 1 && anchored.get(d.name) === 1;
    const g = fit(G, secure, unique);
    if (g && g.inliers >= o.globalMin && g.names >= o.globalMin && !this.conflicts(g.S, strong, secure)) return { corr: g.S, global: true };
    return null;
  }

  // Korrektur S (Segmentkoordinaten) übernehmen
  applyCorrection(seg, S, travel) {
    this.stats.corrections++;
    // Alle Bilder des Segments, damit die nachfolgenden Bilder (die aus diesen
    // weitergerechnet werden) die Korrektur behalten
    for (const f of this.frames.values()) if (f.seg === seg) f.W = matMul(S, f.W);
    if (this.prevTrack?.seg === seg) {
      this.prevTrack.c = this.prevTrack.c.map((p) => applyH(S, ...p));
      this.prevTrack.W = matMul(S, this.prevTrack.W);
    }
    if (this.shock?.seg === seg) this.shock = { ...this.shock, a: matMul(S, this.shock.a), b: matMul(S, this.shock.b) };

    // Seit der letzten Ausrichtung angelegte Karten lagen mit falscher Position:
    // Phantome bekannter Karten verschmelzen, den Rest anteilig mitverschieben
    // (nicht in ein Typzeilen-Echo hinein: das ist keine eigene Karte)
    const echo = this.echoes(seg);
    const secure = this.instances.filter((i) => i.seg === seg && i.anchoredHits >= 1 && !echo.has(i));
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
    for (const x of drop.aliases) keep.aliases.add(x);
    for (const x of drop.coSeen) keep.coSeen.add(x);
    for (const x of drop.together) keep.together.add(x);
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
      bestScore: d.score,
      coSeen: new Set(),
      together: new Set(), // andersnamige Instanzen im selben Bild gelesen
      anchoredHits: 1, // Treffer in Bildern mit sicherer Position (setzt onDetections)
      risky: !!d.risky, // Name steht auch in Typzeilen/Regeltext (cards.json: risky)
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

  updateInstance(inst, d, keepPlace = false) {
    const w = keepPlace ? 0 : 1 / (inst.hits + 1);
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
    // Gegenstücke: alle gezählten Weltkarten des Namens (auch einmal gelesene;
    // sie zählen ja schon)
    const twins = world.filter((b) => b.name === a.name);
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

  // Segment in die Welt einfügen; passt es dort nicht, mit einem älteren
  // nicht eingefügten Segment vereinigen, das dieselben Karten zeigt (z. B.
  // eine Gruppe jenseits einer leeren Fläche, mehrmals angefahren): So
  // sammeln sich deren Lesungen, statt sich auf Bruchstücke zu verteilen.
  tryRelocalize(seg) {
    const confirmed = (t) => this.instances.filter((i) => i.seg === t && i.confirmed);
    const segInst = confirmed(seg);
    if (segInst.length < this.opts.relocalizeMin) return false;
    const world = this.instances.filter((i) => this.segments.get(i.seg)?.merged && i.confirmed);
    const S = world.length ? this.fitSegment(segInst, world) : null;
    if (S) {
      this.mergeSegment(seg, S);
      return true;
    }
    const loose = [...this.segments.keys()].filter((t) => t !== seg && t < seg && !this.segments.get(t).merged);
    for (const t of loose.sort((a, b) => confirmed(b).length - confirmed(a).length)) {
      const target = confirmed(t);
      if (target.length < this.opts.relocalizeMin) continue;
      const L = this.fitSegment(segInst, target);
      if (!L) continue;
      this.mergeSegment(seg, L, t);
      return true;
    }
    return false;
  }

  // Ähnlichkeitstransformation, die die Instanzen segInst auf gleichnamige
  // Instanzen in world legt, oder null (zu wenig Paare, Maßstab oder Drehung
  // unpassend, oder eine Karte landet auf einer anderen)
  fitSegment(segInst, world) {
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
    if (src.length < this.opts.relocalizeMin) return null;
    const unit = world.reduce((s, i) => s + i.unit, 0) / world.length;
    const r = ransacSimilarity(src, dst, { threshold: 0.4 * unit });
    if (!r) return null;
    const inl = r.inliers;
    const distinct = new Set(inl.map((k) => names[k]));
    // Bei doppelten Namen braucht es mehr Bestätigung (sonst falsche Zuordnung möglich)
    const need = ambiguous ? this.opts.relocalizeMin + 1 : this.opts.relocalizeMin;
    if (inl.length < need || distinct.size < this.opts.relocalizeMin) return null;
    // Aus zwei Punktpaaren passt immer eine Transformation: Maßstab und
    // Drehung müssen deshalb zu den Kartengrößen und Leserichtungen passen
    const scale = Math.hypot(r.matrix[0], r.matrix[3]);
    const expect = inl.reduce((s, k) => s + ratios[k], 0) / inl.length;
    if (Math.abs(scale - expect) / expect > this.opts.relocalizeScaleTol) return null;
    const t = inl.map((k) => turns[k]).filter((x) => x !== null);
    if (t.length) {
      const turn = Math.atan2(t.reduce((s, x) => s + Math.sin(x), 0), t.reduce((s, x) => s + Math.cos(x), 0));
      if (Math.abs(wrap(Math.atan2(r.matrix[3], r.matrix[0]) - turn)) > this.opts.relocalizeAngleTol) return null;
    }
    // Keine Karte darf dabei auf einer anderen landen
    if (this.conflicts(r.matrix, segInst, world)) return null;
    return r.matrix;
  }

  // Segment seg mit S in das Segment into übernehmen (0: Welt)
  mergeSegment(seg, S, into = 0) {
    const segInfo = this.segments.get(seg);
    if (into === 0) {
      segInfo.merged = true;
      segInfo.toWorld = S;
    }
    const inTarget = (i) => (into === 0 ? this.segments.get(i.seg)?.merged : i.seg === into);
    const scale = Math.hypot(S[0], S[3]);
    const rot = Math.atan2(S[3], S[0]);
    const moving = this.instances.filter((i) => i.seg === seg);
    this.instances = this.instances.filter((i) => i.seg !== seg);
    for (const inst of moving) {
      const [x, y] = applyH(S, inst.x, inst.y);
      rotateTheta(inst, rot);
      const d = { name: inst.name, alias: [...inst.aliases][0], x, y, unit: inst.unit * scale, score: inst.bestScore, conf: 1 };
      const worldSame = this.instances.filter((i) => inTarget(i) && i.name === inst.name);
      const target = worldSame
        .map((i) => [Math.hypot(i.x - x, i.y - y), i])
        .filter(([dist, i]) => dist < this.radiusFor(i, d))
        .sort((a, b) => a[0] - b[0])[0]?.[1];
      if (target) {
        this.absorb(target, inst);
      } else {
        Object.assign(inst, { x, y, unit: inst.unit * scale, seg: into });
        this.instances.push(inst);
      }
    }
    // Frames dieses Segments in die Koordinaten des Ziels umrechnen
    for (const fr of this.frames.values()) {
      if (fr.seg === seg) {
        fr.W = matMul(S, fr.W);
        fr.seg = into;
      }
    }
    if (this.prevTrack?.seg === seg) this.prevTrack = { seg: into, c: this.prevTrack.c.map((p) => applyH(S, ...p)), W: matMul(S, this.prevTrack.W) };
    if (this.shock?.seg === seg) this.shock = { ...this.shock, seg: into, a: matMul(S, this.shock.a), b: matMul(S, this.shock.b) };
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
    const titles = new Map(); // seg -> bestätigte Instanzen ohne Typzeilen-Echos
    for (const i of this.instances) {
      if (!i.confirmed || this.misread(i)) continue;
      if (!titles.has(i.seg)) titles.set(i.seg, new Set(this.titles(i.seg)));
      if (!titles.get(i.seg).has(i)) continue;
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
        const w = world.filter((b) => b.name === n).length;
        if (w) best = Math.max(best, w + list.filter((a) => a.name === n && this.provenDistinct(a, list, world)).length);
        out.set(n, best);
      }
    for (const [n, c] of this.maxSimultaneous) if (out.has(n) || c >= 2) out.set(n, Math.max(out.get(n) || 0, c));
    return out;
  }

  // Bestätigte Instanzen des Segments ohne Typzeilen-Echos (gefährdeter Name
  // am Ende der Typzeile einer gleichnamigen Karte, z. B. "Basic Land — Forest")
  titles(seg) {
    const echo = this.echoes(seg);
    return this.instances.filter((i) => i.seg === seg && i.confirmed && !echo.has(i));
  }

  echoes(seg) {
    return typeLineEchoes(this.instances.filter((i) => i.seg === seg && i.confirmed), thetaOf);
  }

  // Zwei verschiedene Karten liegen nicht am selben Platz: Liegt dort eine
  // andere, viel öfter gelesene Karte, ist diese hier ein Lesefehler. Ist ihr
  // Name nur ein Teil des anderen ("Mountain" für "Mountain Goat", ein
  // abgeschnittenes Wort), reicht es, dass der längere öfter gelesen wurde.
  // Wurden beide im selben Bild gelesen, sind es zwei Karten (Fächer).
  misread(inst) {
    const o = this.opts;
    const words = ` ${inst.name.toLowerCase()} `;
    return this.instances.some((b) => {
      if (b === inst || b.seg !== inst.seg || b.name === inst.name || b.together.has(inst.id) || inst.together.has(b.id)) return false;
      if (Math.hypot(b.x - inst.x, b.y - inst.y) >= o.conflictRadius * Math.max(b.unit, inst.unit)) return false;
      if (b.hits >= o.misreadRatio * inst.hits && b.hits >= o.misreadRatio) return true;
      return b.hits > inst.hits && ` ${b.name.toLowerCase()} `.includes(words);
    });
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
        return { id: i.id, name: i.name, x, y, unit: i.unit * s, confirmed: i.confirmed, provisional };
      });
  }

  // Kreise (Tracking-Koordinaten), deren Titel nicht erneut gelesen werden müssen.
  // Nur Titel, die gerade erst gelesen wurden: jeder bekannte Titel kommt
  // spätestens jedes dritte OCR-Bild wieder dran, sonst fehlen die Karten als
  // Bezugspunkte gegen Drift.
  skipRegions(frameId, minHits = 4) {
    const recent = (v) => {
      const i = this.instances.find((x) => x.id === v.id);
      return i && i.hits >= minHits && this.frameCounter - i.lastFrame < 2;
    };
    return this.visibleInstances(frameId)
      .filter((v) => v.confirmed && !v.provisional && recent(v))
      .map((v) => ({ cx: v.x, cy: v.y, r: v.unit * 0.25 }));
  }

  get segmentCount() {
    return this.segments.size;
  }
}

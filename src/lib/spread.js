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
import { IDENTITY, applyH, matInv, matMul, localScale, fitSimilarity, ransacSimilarity } from './geometry.js';

// Kartenbreite ≈ 11 × Höhe der Titel-Textbox (PP-OCR-Box inkl. Rand)
export const CARD_WIDTH_PER_TITLE_HEIGHT = 11;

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
  }

  // ---------- Tracking ----------

  newSegment() {
    this.seg++;
    // Segment 0 ist die Welt
    this.segments.set(this.seg, { merged: this.seg === 0, toWorld: this.seg === 0 ? IDENTITY : null });
    return this.seg;
  }

  // Vom Vision-Worker: H bildet Punkte im Referenz-Frame refId auf Punkte im
  // Frame id ab (Tracking-Koordinaten). reset = neues Segment.
  onTrack({ id, refId, H, reset }) {
    let entry = null;
    if (reset || this.seg < 0) {
      this.newSegment();
      entry = { seg: this.seg, W: IDENTITY };
    } else if (H) {
      const ref = this.frames.get(refId);
      const inv = matInv(H);
      if (ref && inv) entry = { seg: ref.seg, W: matMul(ref.W, inv) };
    }
    this.lastTrackOk = !!entry;
    if (!entry) return false;
    this.frames.set(id, entry);
    this.frameOrder.push(id);
    while (this.frameOrder.length > this.opts.historySize) this.frames.delete(this.frameOrder.shift());
    return true;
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
    let W = fr.W;

    // Weltpositionen berechnen
    let dets = detections.map((d) => this.toSeg(d, W));
    dets = this.nms(dets);

    // Maximal gleichzeitig sichtbar (Untergrenze für die Anzahl)
    const perName = new Map();
    for (const d of dets) if (this.isStrong(d)) perName.set(d.name, (perName.get(d.name) || 0) + 1);
    for (const [n, c] of perName) if (c > (this.maxSimultaneous.get(n) || 0)) this.maxSimultaneous.set(n, c);

    // Landmarken-Korrektur: bestätigte bekannte Karten ziehen die Frame-Pose gerade
    const corr = this.landmarkCorrection(dets, seg);
    if (corr) {
      W = matMul(corr, W);
      fr.W = W;
      dets = detections.map((d) => this.toSeg(d, W));
      dets = this.nms(dets);
    }

    const assigned = this.assign(dets, seg);
    for (const [di, inst] of assigned) this.updateInstance(inst, dets[di]);
    const seen = [...assigned.values()];
    dets.forEach((d, di) => {
      if (!assigned.has(di)) seen.push(this.createInstance(d, seg));
    });
    // Merken, welche Instanzen gleichzeitig zu sehen waren: die sind sicher verschieden
    for (const a of seen) for (const b of seen) if (a !== b && a.name === b.name) a.coSeen.add(b.id);
    this.mergeSplitInstances(seg);

    if (!this.segments.get(seg).merged) this.tryRelocalize(seg);
    return { used: true, corrected: !!corr };
  }

  toSeg(d, W) {
    const [x, y] = applyH(W, d.rect.cx, d.rect.cy);
    const s = localScale(W, d.rect.cx, d.rect.cy);
    return { ...d, x, y, unit: Math.max(1, d.rect.h * s * CARD_WIDTH_PER_TITLE_HEIGHT) };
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

  landmarkCorrection(dets, seg) {
    const confirmed = this.instances.filter((i) => i.seg === seg && i.confirmed && i.hits >= 2);
    if (confirmed.length < 2) return null;
    const pairs = [];
    const usedI = new Set();
    for (const d of dets) {
      if (!this.isStrong(d)) continue;
      const cands = confirmed.filter((i) => i.name === d.name && Math.hypot(i.x - d.x, i.y - d.y) < 1.5 * i.unit);
      if (cands.length !== 1 || usedI.has(cands[0])) continue; // nur eindeutige Landmarken
      usedI.add(cands[0]);
      pairs.push([d, cands[0]]);
    }
    if (pairs.length < 2) return null;
    const S = fitSimilarity(pairs.map(([d]) => [d.x, d.y]), pairs.map(([, i]) => [i.x, i.y]));
    if (!S) return null;
    const scale = Math.hypot(S[0], S[3]);
    if (scale < 0.8 || scale > 1.25) return null;
    // nur anwenden, wenn die Abweichung spürbar ist (sonst rauscht es nur)
    const err = pairs.reduce((s, [d, i]) => s + Math.hypot(d.x - i.x, d.y - i.y) / i.unit, 0) / pairs.length;
    return err > 0.08 ? S : null;
  }

  createInstance(d, seg) {
    const inst = {
      id: this.nextId++,
      name: d.name,
      aliases: new Set(d.alias ? [d.alias] : []),
      seg,
      x: d.x,
      y: d.y,
      unit: d.unit,
      hits: 1,
      confirmed: d.score >= this.opts.instantConfirmScore && d.conf >= this.opts.instantConfirmConf && this.opts.confirmHits <= 2,
      lastFrame: this.frameCounter,
      bestScore: d.score,
      coSeen: new Set(),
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
        keep.hits += drop.hits;
        keep.confirmed = keep.confirmed || drop.confirmed;
        for (const x of drop.aliases) keep.aliases.add(x);
        for (const x of drop.coSeen) keep.coSeen.add(x);
        this.instances = this.instances.filter((i) => i !== drop);
        return this.mergeSplitInstances(seg);
      }
  }

  updateInstance(inst, d) {
    const w = 1 / (inst.hits + 1);
    inst.x += (d.x - inst.x) * w;
    inst.y += (d.y - inst.y) * w;
    inst.unit += (d.unit - inst.unit) * w;
    inst.hits++;
    if (d.alias) inst.aliases.add(d.alias);
    inst.lastFrame = this.frameCounter;
    inst.bestScore = Math.max(inst.bestScore, d.score);
    if (inst.hits >= this.opts.confirmHits) inst.confirmed = true;
  }

  tryRelocalize(seg) {
    const segInst = this.instances.filter((i) => i.seg === seg && i.confirmed);
    const world = this.instances.filter((i) => this.segments.get(i.seg)?.merged && i.confirmed);
    if (segInst.length < this.opts.relocalizeMin || !world.length) return false;
    const src = [], dst = [], names = [], ratios = [];
    const nameCount = (list, n) => list.filter((i) => i.name === n).length;
    let ambiguous = false;
    for (const a of segInst)
      for (const b of world)
        if (a.name === b.name) {
          src.push([a.x, a.y]);
          dst.push([b.x, b.y]);
          names.push(a.name);
          ratios.push(b.unit / a.unit);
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
    // Maßstab muss zu den gemessenen Kartengrößen passen
    const scale = Math.hypot(r.matrix[0], r.matrix[3]);
    const expect = inl.reduce((s, k) => s + ratios[k], 0) / inl.length;
    if (Math.abs(scale - expect) / expect > 0.3) return false;
    this.mergeSegment(seg, r.matrix);
    return true;
  }

  mergeSegment(seg, S) {
    const segInfo = this.segments.get(seg);
    segInfo.merged = true;
    segInfo.toWorld = S;
    const scale = Math.hypot(S[0], S[3]);
    const moving = this.instances.filter((i) => i.seg === seg);
    this.instances = this.instances.filter((i) => i.seg !== seg);
    for (const inst of moving) {
      const [x, y] = applyH(S, inst.x, inst.y);
      const d = { name: inst.name, alias: [...inst.aliases][0], x, y, unit: inst.unit * scale, score: inst.bestScore, conf: 1 };
      const worldSame = this.instances.filter((i) => this.segments.get(i.seg)?.merged && i.name === inst.name);
      const target = worldSame
        .map((i) => [Math.hypot(i.x - x, i.y - y), i])
        .filter(([dist, i]) => dist < this.radiusFor(i, d))
        .sort((a, b) => a[0] - b[0])[0]?.[1];
      if (target) {
        target.hits += inst.hits;
        target.confirmed = target.confirmed || inst.confirmed;
        for (const a of inst.aliases) target.aliases.add(a);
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
    // Instanzen in Segment 0 normalisieren
    for (const i of this.instances) if (this.segments.get(i.seg)?.merged) i.seg = 0;
    this.segments.delete(seg);
  }

  // ---------- Ergebnis ----------

  // Anzahl pro Name: Welt-Instanzen; nicht eingefügte Segmente zählen per
  // Maximum (vermutlich dieselben Karten erneut gesehen); Untergrenze: maximal
  // gleichzeitig sichtbar.
  counts() {
    const perSeg = new Map(); // seg -> Map(name -> n)
    for (const i of this.instances) {
      if (!i.confirmed) continue;
      const seg = this.segments.get(i.seg)?.merged ? 0 : i.seg;
      if (!perSeg.has(seg)) perSeg.set(seg, new Map());
      const m = perSeg.get(seg);
      m.set(i.name, (m.get(i.name) || 0) + 1);
    }
    const out = new Map();
    for (const m of perSeg.values()) for (const [n, c] of m) out.set(n, Math.max(out.get(n) || 0, c));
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
        return { id: i.id, name: i.name, x, y, unit: i.unit * s, confirmed: i.confirmed, provisional };
      });
  }

  // Kreise (Tracking-Koordinaten), deren Titel nicht erneut gelesen werden müssen
  skipRegions(frameId, minHits = 4) {
    return this.visibleInstances(frameId)
      .filter((v) => v.confirmed && !v.provisional && this.instances.find((i) => i.id === v.id)?.hits >= minHits)
      .map((v) => ({ cx: v.x, cy: v.y, r: v.unit * 0.25 }));
  }

  get segmentCount() {
    return this.segments.size;
  }
}

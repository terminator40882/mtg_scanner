// Steuerung der Scan-Pipeline:
// Kamera-Frame → Vision-Worker (Bewegung, Schärfe) + OCR-Worker (Titel) → Zähl-Logik → Liste
import { selectCard } from './lib/card-plane.js';
import { SpreadCounter } from './lib/spread.js';
import { PhysicalStack } from './lib/physical-stack.js';
import { StackCounter } from './lib/stack.js';
import { PerfController } from './perf.js';
import { capCounts } from './lib/collection.js';

const TRACK_W = 640;

// Ist die Titelzeile womöglich vom Bildrand abgeschnitten? Entscheidend sind
// Anfang und Ende der Zeile ("Lightning B" würde sonst zu "Blightning").
// Ein Titel, der vollständig dicht am oberen oder unteren Rand liegt, zählt.
export function clippedAtEdge(rect, w, h) {
  const m = Math.max(3, 0.25 * rect.h);
  const dx = (Math.cos(rect.angle) * rect.w) / 2, dy = (Math.sin(rect.angle) * rect.w) / 2;
  return [[rect.cx - dx, rect.cy - dy], [rect.cx + dx, rect.cy + dy]].some(([x, y]) => x < m || y < m || x > w - m || y > h - m);
}

export class Scanner {
  constructor({ video, overlay, collection, feedback, ui }) {
    this.video = video;
    this.overlay = overlay;
    this.collection = collection;
    this.feedback = feedback; // (name, kind) => void
    this.ui = ui; // {status(text), hint(text|null), last(name)}
    this.mode = 'spread';
    this.running = false;
    this.spread = new SpreadCounter();
    this.stack = new StackCounter();
    this.perf = new PerfController();
    this.frameSeq = 0;
    this.visionBusy = false;
    this.ocrBusy = false;
    this.ocrReady = false;
    this.visionReady = false;
    this.lastTrackId = null;
    this.lastDetections = { t: 0, list: [], debug: null };
    this.quads = [];
    this.sharpHist = [];
    this.resets = [];
    this.lostSince = null;
    this.lastLost = null;
    this.debug = false;
    this.info = {};
    // Gründe, aus denen gerade nicht gescannt wird (z. B. Liste oder Einstellungen offen)
    this.pauses = new Set();
    // Kennung der aktuellen Bild-/Zeichenschleife: alte Rückrufe laufen ins Leere
    this.loopGen = 0;
  }

  // ---------- Worker ----------

  // Commander-Modus: name -> Höchstzahl im Deck (sonst null)
  get deckLimit() {
    return this.spread.opts.deckLimit;
  }
  set deckLimit(fn) {
    this.spread.opts.deckLimit = fn || null;
  }

  async initWorkers({ base, version, backend, cardsUrl, onProgress }) {
    this.ocr = new Worker(new URL('./workers/ocr.worker.js', import.meta.url), { type: 'module' });
    this.vision = new Worker(`${base}workers/vision.worker.js?v=${version}`);
    const ocrReady = new Promise((resolve, reject) => {
      this.ocr.onmessage = (e) => {
        const m = e.data;
        if (m.type === 'status') onProgress?.(m.text);
        else if (m.type === 'ready') {
          this.ocrReady = true;
          this.info.ocr = m;
          this.perf.setBackend(m.backend);
          this.ocr.onmessage = (ev) => this.onOcrMessage(ev.data);
          resolve(m);
        } else if (m.type === 'error') reject(new Error(m.message));
      };
    });
    const visionReady = new Promise((resolve, reject) => {
      this.vision.onmessage = (e) => {
        if (e.data.type === 'ready') {
          this.visionReady = true;
          this.vision.onmessage = (ev) => this.onVisionMessage(ev.data);
          resolve();
        } else if (e.data.type === 'error') reject(new Error(e.data.message));
      };
      this.vision.onerror = (e) => reject(new Error(e.message || 'Vision-Worker konnte nicht starten'));
    });
    // Annahme Hochformat-Video (für WebNN, das feste Größen braucht)
    this.ocr.postMessage({ type: 'init', base, version, backend, cardsUrl, detShape: [736, 1280] });
    this.vision.postMessage({ type: 'init', base, version });
    const [ocrInfo] = await Promise.all([ocrReady, visionReady]);
    return ocrInfo;
  }

  // ---------- Steuerung ----------

  setPhysical(enabled) {
    this.physical = enabled;
    this.stack = enabled ? new PhysicalStack() : new StackCounter();
    this.stackStart = this.frameSeq;
    this.cardQuad = null;
  }

  setMode(mode) {
    if (mode === this.mode) return;
    this.finishSpread();
    this.discardThrough = this.frameSeq;
    this.mode = mode;
    this.setPhysical(this.physical);
    this.vision?.postMessage({ type: 'reset' });
  }

  // Ausbreiten-Sitzung abschließen: gezählte Karten fest übernehmen
  finishSpread() {
    this.collection.commitLayer();
    this.spread.reset();
    this.lastTrackId = null;
    this.vision?.postMessage({ type: 'reset' });
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.startLoops();
  }

  stop() {
    this.running = false;
    this.loopGen++;
  }

  get paused() {
    return this.pauses.size > 0;
  }

  // Scannt gerade (gestartet und nicht angehalten)
  get active() {
    return this.running && !this.paused;
  }

  // Scannen anhalten/fortsetzen. Mehrere Gründe möglich; fortgesetzt wird erst,
  // wenn keiner mehr besteht. Der Ausbreiten-Durchgang bleibt erhalten.
  setPaused(reason, on) {
    const was = this.paused;
    if (on) this.pauses.add(reason);
    else this.pauses.delete(reason);
    if (this.paused === was) return;
    if (this.paused) {
      this.discardThrough = this.frameSeq;
      this.cardQuad = null;
      if (this.mode === 'stack' && this.physical) this.stack.interrupt();
      this.loopGen++;
      this.video.pause?.();
      this.lastDetections = { t: 0, list: [], debug: null };
      this.ui.hint(null);
      return;
    }
    // Die Kamera kann inzwischen bewegt worden sein: Tracking neu ansetzen
    // (Ausbreiten: neues Segment, das sich über bekannte Karten wieder einfügt;
    // Stapel: keine Scheinbewegung gegenüber dem Bild vor der Pause)
    this.vision?.postMessage({ type: 'reset', full: true });
    this.lastTrackId = null;
    this.sharpHist = [];
    this.resets = [];
    this.lostSince = null;
    this.lastLost = null;
    this.video.play?.()?.catch?.(() => {});
    if (this.running) this.startLoops();
  }

  startLoops() {
    const gen = ++this.loopGen;
    this.schedule(gen);
    const drawLoop = () => {
      if (gen !== this.loopGen || !this.active) return;
      this.drawOverlay();
      requestAnimationFrame(drawLoop);
    };
    requestAnimationFrame(drawLoop);
  }

  schedule(gen = this.loopGen) {
    if (gen !== this.loopGen || !this.active) return;
    const cb = (now) => {
      if (gen === this.loopGen) this.onFrame(now, gen);
    };
    if (this.video.requestVideoFrameCallback) this.video.requestVideoFrameCallback(cb);
    else requestAnimationFrame(cb);
  }

  onFrame(now, gen = this.loopGen) {
    try {
      if (this.active && this.visionReady && !this.visionBusy && this.video.videoWidth) this.dispatch(now);
    } finally {
      this.schedule(gen);
    }
  }

  dispatch(now) {
    const vw = this.video.videoWidth, vh = this.video.videoHeight;
    const id = ++this.frameSeq;
    const tw = TRACK_W, th = Math.round((TRACK_W * vh) / vw);
    this.k = tw / vw; // Video-Pixel -> Tracking-Pixel
    this.visionBusy = true;
    const g = this.mode === 'stack' && this.physical ? this.overlay.stackGuide() : null;
    const guide = g && { x: g.x * this.k, y: g.y * this.k, w: g.w * this.k, h: g.h * this.k };
    const wantQuads = this.debug || id % 3 === 0;
    createImageBitmap(this.video, { resizeWidth: tw, resizeHeight: th, resizeQuality: 'low' })
      .then((bitmap) => this.vision.postMessage({ type: 'track', id, ts: now, bitmap, guide, quads: wantQuads, adaptive: this.mode === 'spread' }, [bitmap]))
      .catch(() => (this.visionBusy = false));

    if (this.ocrReady && !this.ocrBusy && this.ocrAllowed()) {
      this.ocrBusy = true;
      const roi = this.mode === 'stack' ? this.stackRoi(vw, vh) : null;
      const skip = this.mode === 'spread' && this.lastTrackId !== null
        ? this.spread.skipRegions(this.lastTrackId).map((r) => ({ cx: r.cx / this.k, cy: r.cy / this.k, r: r.r / this.k }))
        : [];
      createImageBitmap(this.video)
        .then((bitmap) =>
          this.ocr.postMessage(
            { type: 'frame', id, bitmap, roi, quad: guide && now - this.quadTime < 350 ? this.cardQuad : null, longSide: this.mode === 'stack' ? Math.min(this.perf.longSide, 960) : this.perf.longSide, maxCandidates: this.mode === 'stack' ? 12 : this.perf.maxCandidates, skip, debug: this.debug, t: now },
            [bitmap],
          ),
        )
        .catch(() => (this.ocrBusy = false));
    }
  }

  ocrAllowed() {
    // Ausbreiten: unscharfe Frames überspringen (Bewegungsunschärfe)
    return this.mode !== 'spread' || !this.blurry();
  }

  // Letztes Bild deutlich unschärfer als zuletzt üblich
  blurry() {
    const last = this.sharpHist[this.sharpHist.length - 1];
    if (last === undefined) return false;
    const sorted = this.sharpHist.slice().sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    return last < median * 0.45;
  }

  // Stapel: nur den sichtbaren Bildausschnitt auswerten (großzügig um den Rahmen)
  stackRoi(vw, vh) {
    const v = this.overlay.visibleRect();
    const x = Math.max(0, Math.floor(v.x)), y = Math.max(0, Math.floor(v.y));
    return [x, y, Math.min(vw - x, Math.ceil(v.w)), Math.min(vh - y, Math.ceil(v.h))];
  }

  // ---------- Ergebnisse ----------

  onVisionMessage(m) {
    if (m.type === 'error') {
      this.visionBusy = false;
      console.warn('Vision:', m.message);
      return;
    }
    if (m.type !== 'track') return;
    this.visionBusy = false;
    if (this.paused || m.id <= this.discardThrough) return; // Ergebnis aus der Zeit vor der Pause verwerfen
    this.perf.onTrack();
    this.sharpHist.push(m.sharpness);
    if (this.sharpHist.length > 30) this.sharpHist.shift();
    if (m.quads?.length || this.quads.length) this.quads = (m.quads || []).map((q) => q.map(([x, y]) => [x / this.k, y / this.k]));
    if (this.mode === 'spread') {
      const t = { id: m.id, refId: m.refId, H: m.H, reset: m.reset, width: m.width, height: m.height };
      if (globalThis.__SPREAD_TRACE) console.debug('SPREAD-T ' + JSON.stringify(t)); // E2E: Eingaben zum Nachspielen
      this.spread.onTrack(t);
      if (this.spread.frameTransform(m.id)) this.lastTrackId = m.id;
      const now = performance.now();
      // Leere Fläche (kaum Struktur): Langsamer hilft nicht, zurück zu den Karten
      if (m.lost) this.lostSince ??= now;
      else this.lostSince = null;
      if (m.lost) this.lastLost = now;
      // Neuanfang direkt nach einer leeren Strecke ist normal (neue Kartengruppe)
      if (m.reset && this.frameSeq > 5 && !(now - (this.lastLost ?? -Infinity) < 1500)) this.resets.push(now);
      this.resets = this.resets.filter((t) => now - t < 2500);
      const blurry = !this.ocrAllowed();
      const empty = this.lostSince != null && now - this.lostSince > 700;
      this.ui.hint(empty ? 'Hier fehlt Struktur – Kamera wieder über die Karten führen' : this.resets.length >= 2 ? 'Langsamer bewegen' : blurry ? 'Unscharf – ruhiger halten' : null);
      if (this.debug && (m.reset || m.lost || m.lowTexture)) console.debug(`spread track #${m.id} ${m.reset ? 'NEU' : m.lost ? 'leer' : m.H ? 'ok' : 'fehlt'} Punkte=${m.features} Schwelle=${m.threshold} Segmente=${this.spread.segmentCount}`);
    } else {
      if (m.id <= this.stackStart) return;
      if (this.physical) {
        this.stack.onTrack(m);
        if (m.motion >= 12) this.cardQuad = null;
        else if (this.quads.length) {
          this.cardQuad = selectCard(this.quads, this.overlay.stackGuide());
          this.quadTime = m.ts;
        }
      } else this.stack.onMotion(m.residual, m.ts, m.motion, this.blurry());
      if (this.debug) console.debug(`stack motion t=${Math.round(m.ts)} res=${(m.residual ?? -1).toFixed(1)} raw=${m.motion.toFixed(1)} H=${!!m.H}`);
      this.ui.hint(null);
    }
  }

  onOcrMessage(m) {
    if (m.type === 'error') {
      this.ocrBusy = false;
      console.warn('OCR:', m.message);
      this.ui.status('OCR-Fehler: ' + m.message);
      return;
    }
    if (m.type !== 'result') return;
    this.ocrBusy = false;
    if (this.paused || m.id <= this.discardThrough) return; // nichts zählen, solange ein Menü offen ist
    this.perf.onOcr(m.timings);
    this.lastDetections = { t: performance.now(), list: m.detections, debug: m.debugLines };
    if (this.mode === 'spread') this.handleSpread(m);
    else this.handleStack(m);
    this.updateStatus(m);
  }

  handleSpread(m) {
    const k = this.k;
    // Titel am Bildrand können abgeschnitten sein ("Lightning B" -> "Blightning"):
    // beim Schwenken kommen sie gleich ganz ins Bild, erst dann lesen
    const vw = this.video.videoWidth, vh = this.video.videoHeight;
    const dets = m.detections.filter((d) => !vw || !clippedAtEdge(d.rect, vw, vh)).map((d) => ({
      ...d,
      rect: { cx: d.rect.cx * k, cy: d.rect.cy * k, w: d.rect.w * k, h: d.rect.h * k, angle: d.rect.angle },
    }));
    if (this.debug && dets.length) console.debug(`spread read #${m.id} ` + dets.map((d) => `${d.name} "${d.text}" x=${Math.round(d.rect.cx)} w=${Math.round(d.rect.w)}`).join(' | '));
    // alle Textzeilen: Wo eine bekannte Karte liegen müsste, aber keine Zeile
    // ist, liegt sie nicht (mehr) (Drift oder verschobene Karte)
    const view = m.lineBoxes && vw ? { lines: m.lineBoxes.map(([x, y, h]) => [x * k, y * k, h * k]), width: vw * k, height: vh * k } : null;
    if (globalThis.__SPREAD_TRACE) console.debug('SPREAD-D ' + JSON.stringify({ id: m.id, dets, view, fragments: m.fragments || 0 }));
    const r = this.spread.onDetections(m.id, dets, view);
    if (!r.used) return;
    if (r.drift && this.debug) console.debug(`spread: ${r.drift === 'drift' ? 'Drift korrigiert' : 'Karte verschoben'} (#${m.id})`);
    if (r.relocalized && this.debug) console.debug(`spread: neu ausgerichtet (${this.spread.stats.merged} Phantome verschmolzen)`);
    const added = this.collection.setLayer(capCounts(this.spread.counts(), this.deckLimit, (n) => this.collection.base(n)));
    for (const name of added) {
      this.ui.last(name);
      this.feedback(name, 'soft');
    }
  }

  handleStack(m) {
    const g = this.overlay.stackGuide();
    // Titel der obersten Karte: größte Schrift, horizontal im Bereich des Rahmens
    const cand = m.detections.filter((d) => d.rect.cx > g.x - g.w * 0.25 && d.rect.cx < g.x + g.w * 1.25);
    cand.sort((a, b) => b.rect.h - a.rect.h);
    if (m.id <= this.stackStart) return;
    const top = this.physical ? cand.find(d => d.rect.cy > g.y - g.h * 0.15 &&
      d.rect.cy < g.y + g.h * 0.32 && !clippedAtEdge(d.rect, this.video.videoWidth, this.video.videoHeight)) : cand[0];
    const det = top && top.risky && !top.layout ? { ...top, weak: true } : top;
    const counted = this.stack.onFrame(m.t ?? performance.now(), det);
    if (this.debug) console.debug(`stack read t=${Math.round(m.t)} ${det ? det.name + ' h=' + Math.round(det.rect.h) + ' cx=' + Math.round(det.rect.cx) : '-'} -> ${counted || ''} [${this.stack.status.state}]`);
    if (counted && this.deckLimit && this.collection.get(counted) >= this.deckLimit(counted)) {
      // Commander: Karte ist schon im Deck, ein zweites Exemplar gibt es nicht
      this.ui.last(`${counted} (schon in der Liste)`);
      this.feedback(counted, 'soft');
    } else if (counted) {
      this.collection.add(counted, 1);
      this.ui.last(counted);
      this.overlay.showFlash(counted);
      this.feedback(counted, 'strong');
    }
  }

  // Stapel: letzte Karte noch einmal zählen
  repeatLast() {
    const name = this.stack.manualRepeat();
    if (name) {
      this.collection.add(name, 1);
      this.feedback(name, 'strong');
    }
    return name;
  }

  updateStatus(m) {
    const o = this.info.ocr || {};
    const be = { webnn: 'WebNN', 'webgpu-fp16': 'WebGPU FP16', webgpu: 'WebGPU', wasm: `CPU ×${o.threads || 1}` }[o.backend] || o.backend;
    this.ui.status(
      `${be} · OCR ${this.perf.ocrFps.toFixed(1)}/s (${Math.round(m.timings.total)} ms) · Tracking ${this.perf.trackFps.toFixed(0)}/s · ${m.candidates}/${m.lines} Zeilen`,
    );
  }

  drawOverlay() {
    const fresh = performance.now() - this.lastDetections.t < 700;
    const state = {
      mode: this.mode,
      detections: fresh ? this.lastDetections.list : [],
      debugLines: this.debug && fresh ? this.lastDetections.debug : null,
      quads: this.debug ? this.quads : null,
      stackState: this.stack.status.state,
      stackHint: this.stack.status.state === 'counted' ? 'Gezählt – Karte abnehmen' : this.stack.status.state === 'ready-again' ? 'Bereit für die nächste Karte' : 'Karte in den Rahmen legen',
    };
    if (this.mode === 'spread' && this.lastTrackId !== null) {
      // Karten, an deren Stelle wiederholt nichts liegt, nicht anzeigen (Geister)
      state.instances = this.spread
        .visibleInstances(this.lastTrackId)
        .filter((i) => !i.stale)
        .map((i) => ({ ...i, x: i.x / this.k, y: i.y / this.k }));
    }
    this.overlay.draw(state);
  }
}

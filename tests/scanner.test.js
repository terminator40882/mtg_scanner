// Scanner anhalten/fortsetzen (Liste oder Einstellungen offen), mit Attrappen
// für Video und Worker
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Scanner } from '../src/scanner.js';
import { Collection } from '../src/lib/collection.js';

function fakeVideo() {
  const cbs = [];
  return {
    videoWidth: 1280,
    videoHeight: 720,
    paused: false,
    requestVideoFrameCallback(cb) {
      cbs.push(cb);
    },
    pause() {
      this.paused = true;
    },
    play() {
      this.paused = false;
      return Promise.resolve();
    },
    // nächstes Kamerabild: alle wartenden Rückrufe aufrufen
    tick(now = 0) {
      cbs.splice(0).forEach((cb) => cb(now));
    },
    get pending() {
      return cbs.length;
    },
  };
}

function make() {
  const video = fakeVideo();
  const collection = new Collection(null);
  const ui = { status() {}, hint() {}, last() {} };
  const overlay = { draw() {}, visibleRect: () => ({ x: 0, y: 0, w: 1280, h: 720 }), stackGuide: () => ({ x: 0, y: 0, w: 100, h: 100 }) };
  const sc = new Scanner({ video, overlay, collection, feedback() {}, ui });
  sc.visionReady = sc.ocrReady = true;
  sc.vision = { postMessage: vi.fn() };
  sc.ocr = { postMessage: vi.fn() };
  sc.dispatch = vi.fn(); // in Node gibt es kein createImageBitmap
  sc.k = 0.5; // Video -> Tracking-Pixel (setzt sonst dispatch)
  return { sc, video, collection };
}

const track = (id) => ({ type: 'track', id, refId: null, reset: true, H: null, sharpness: 100, motion: 0, residual: null, width: 640, height: 360, ts: 0 });
const ocrResult = (id) => ({
  type: 'result',
  id,
  t: 0,
  detections: [{ name: 'Sol Ring', alias: 'Sol Ring', score: 1, conf: 0.99, rect: { cx: 600, cy: 300, w: 200, h: 30, angle: 0 } }],
  timings: { total: 100 },
  candidates: 1,
  lines: 1,
});

describe('Scanner: Pause im Menü', () => {
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', () => 0);
  });

  it('angehalten werden keine Bilder verschickt und keine Rückrufe neu angemeldet', () => {
    const { sc, video } = make();
    sc.start();
    video.tick();
    expect(sc.dispatch).toHaveBeenCalledTimes(1);
    sc.setPaused('list', true);
    expect(video.paused).toBe(true);
    video.tick();
    expect(sc.dispatch).toHaveBeenCalledTimes(1);
    expect(video.pending).toBe(0);
  });

  it('Ergebnisse, die während der Pause ankommen, zählen nicht', () => {
    // Gegenprobe ohne Pause: dieselben Nachrichten zählen die Karte
    const a = make();
    a.sc.onVisionMessage(track(1));
    a.sc.onOcrMessage(ocrResult(1));
    expect(a.collection.get('Sol Ring')).toBe(1);

    const b = make();
    b.sc.ocrBusy = b.sc.visionBusy = true;
    b.sc.setPaused('list', true);
    b.sc.onVisionMessage(track(1));
    b.sc.onOcrMessage(ocrResult(1));
    expect(b.collection.get('Sol Ring')).toBe(0);
    expect([b.sc.ocrBusy, b.sc.visionBusy]).toEqual([false, false]);
  });

  it('Fortsetzen setzt das Tracking zurück und startet genau eine Schleife', () => {
    const { sc, video } = make();
    sc.start();
    sc.setPaused('list', true); // alter Rückruf bleibt beim Browser angemeldet
    sc.setPaused('list', false);
    expect(sc.vision.postMessage).toHaveBeenCalledWith({ type: 'reset', full: true });
    expect(video.paused).toBe(false);
    video.tick(); // alter Rückruf läuft ins Leere, neuer verschickt ein Bild
    expect(sc.dispatch).toHaveBeenCalledTimes(1);
    expect(video.pending).toBe(1);
    video.tick();
    expect(sc.dispatch).toHaveBeenCalledTimes(2);
    expect(video.pending).toBe(1);
  });

  it('mehrere Gründe: weiter geht es erst, wenn keiner mehr besteht', () => {
    const { sc, video } = make();
    sc.start();
    sc.setPaused('list', true);
    sc.setPaused('settings', true);
    sc.setPaused('list', false);
    expect(sc.paused).toBe(true);
    expect(sc.vision.postMessage).not.toHaveBeenCalled();
    video.tick();
    expect(sc.dispatch).not.toHaveBeenCalled();
    sc.setPaused('settings', false);
    expect(sc.active).toBe(true);
    video.tick();
    expect(sc.dispatch).toHaveBeenCalledTimes(1);
  });

  it('Titel am Bildrand (womöglich abgeschnitten) zählen im Ausbreiten-Modus nicht', () => {
    const { sc, collection } = make();
    sc.onVisionMessage(track(1));
    const atEdge = ocrResult(1);
    // "Lightning B" ganz rechts: hier als Sol Ring, der über den Rand ragt
    atEdge.detections[0].rect = { cx: 1230, cy: 300, w: 110, h: 30, angle: 0 };
    sc.onOcrMessage(atEdge);
    expect(collection.get('Sol Ring')).toBe(0);
    sc.onVisionMessage({ ...track(2), reset: false, refId: 1, H: [1, 0, 0, 0, 1, 0, 0, 0, 1] });
    sc.onOcrMessage(ocrResult(2)); // weiter innen: zählt
    expect(collection.get('Sol Ring')).toBe(1);
  });

  it('Textzeilen gehen in Tracking-Pixeln an den Ausbreiten-Zähler (Leerstellen)', () => {
    const { sc } = make();
    const spy = vi.spyOn(sc.spread, 'onDetections');
    sc.onVisionMessage(track(1));
    sc.onOcrMessage({ ...ocrResult(1), lineBoxes: [[600, 300, 30], [100, 50, 20]] });
    const view = spy.mock.calls[0][2];
    expect(view.lines).toEqual([[300, 150, 15], [50, 25, 10]]);
    expect(view.width).toBe(640);
    expect(view.height).toBe(360);
    // ohne Textzeilen (älterer Worker): keine Leerstellen-Prüfung
    sc.onVisionMessage({ ...track(2), reset: false, refId: 1, H: [1, 0, 0, 0, 1, 0, 0, 0, 1] });
    sc.onOcrMessage(ocrResult(2));
    expect(spy.mock.calls[1][2]).toBe(null);
  });

  it('vollständiger Titel dicht am oberen Rand zählt', () => {
    const { sc, collection } = make();
    sc.onVisionMessage(track(1));
    const top = ocrResult(1);
    top.detections[0].rect = { cx: 600, cy: 12, w: 200, h: 30, angle: 0 };
    sc.onOcrMessage(top);
    expect(collection.get('Sol Ring')).toBe(1);
  });

  it('leere Fläche: Struktur-Hinweis statt "Langsamer bewegen"', () => {
    const { sc } = make();
    const hints = [];
    sc.ui.hint = (h) => hints.push(h);
    sc.frameSeq = 10;
    let t = 0;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => t);
    const msg = (id, extra = {}) => ({ ...track(id), reset: false, refId: 1, ...extra });
    sc.onVisionMessage(track(1));
    for (const [id, at] of [[2, 100], [3, 400], [4, 900]]) {
      t = at;
      sc.onVisionMessage(msg(id, { lost: true }));
    }
    expect(hints.at(-1)).toMatch(/fehlt Struktur/);
    // neue Kartengruppe nach der leeren Strecke: Neuanfänge sind hier normal
    t = 1000;
    sc.onVisionMessage(msg(5, { reset: true, refId: null }));
    t = 1100;
    sc.onVisionMessage(msg(6, { reset: true, refId: null }));
    expect(hints.at(-1)).not.toBe('Langsamer bewegen');
    // Abrisse mitten auf den Karten: weiterhin "Langsamer bewegen"
    t = 5000;
    sc.onVisionMessage(msg(7, { reset: true, refId: null }));
    t = 5200;
    sc.onVisionMessage(msg(8, { reset: true, refId: null }));
    expect(hints.at(-1)).toBe('Langsamer bewegen');
    now.mockRestore();
  });

  it('Bild-Auftrag an den Vision-Worker: Anpassung an wenig Struktur nur im Ausbreiten-Modus', async () => {
    const { sc, video } = make();
    sc.dispatch = Scanner.prototype.dispatch; // echtes dispatch, Bitmap als Attrappe
    vi.stubGlobal('createImageBitmap', async () => ({ close() {} }));
    sc.ocrAllowed = () => false;
    sc.start();
    video.tick();
    await new Promise((r) => setTimeout(r, 0));
    expect(sc.vision.postMessage.mock.calls.at(-1)[0]).toMatchObject({ type: 'track', adaptive: true });
  });

  it('vor dem Start: Pause und Fortsetzen starten keine Schleife', () => {
    const { sc, video } = make();
    sc.setPaused('list', true);
    sc.setPaused('list', false);
    expect(video.pending).toBe(0);
    expect(sc.active).toBe(false);
  });
});

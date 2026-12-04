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

  it('vor dem Start: Pause und Fortsetzen starten keine Schleife', () => {
    const { sc, video } = make();
    sc.setPaused('list', true);
    sc.setPaused('list', false);
    expect(video.pending).toBe(0);
    expect(sc.active).toBe(false);
  });
});

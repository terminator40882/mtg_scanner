import './styles.css';
import { Camera, pickDefaultCamera } from './camera.js';
import { Collection, deckLimitFor } from './lib/collection.js';
import { CardMatcher } from './lib/matcher.js';
import { Overlay } from './ui/overlay.js';
import { ListView } from './ui/list.js';
import { Scanner } from './scanner.js';

/* global __ASSET_VERSION__, __BUILD_DATE__ */
const BASE = import.meta.env.BASE_URL;
const VERSION = __ASSET_VERSION__;
const $ = (id) => document.getElementById(id);

// ---------- Einstellungen ----------
const SETTINGS_KEY = 'mtg-scanner.settings.v1';
const settings = {
  camera: '',
  resolution: '2160',
  backend: 'auto',
  sound: true,
  vibrate: true,
  debug: false,
  singleton: false,
  mode: 'spread',
  ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'),
};
const saveSettings = () => localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));

// ---------- Service Worker + Cross-Origin-Isolation ----------
async function setupServiceWorker() {
  if (!('serviceWorker' in navigator) || import.meta.env.DEV) return;
  try {
    await navigator.serviceWorker.register(`${BASE}sw.js`, { scope: BASE });
    // Beim allerersten Besuch ist die Seite noch nicht isoliert: sobald der
    // Service Worker übernimmt, einmal neu laden (für WASM-Threads)
    if (!self.crossOriginIsolated && !sessionStorage.getItem('coi-reloaded')) {
      const reload = () => {
        sessionStorage.setItem('coi-reloaded', '1');
        location.reload();
      };
      if (navigator.serviceWorker.controller) reload();
      else navigator.serviceWorker.addEventListener('controllerchange', reload, { once: true });
    }
  } catch (e) {
    console.warn('Service Worker:', e);
  }
}

// ---------- UI-Helfer ----------
let toastTimer = null;
// toast(text, ms) oder toast(text, {ms, action: {label, run}})
function toast(text, opts = {}) {
  if (typeof opts === 'number') opts = { ms: opts };
  const el = $('toast');
  el.replaceChildren(document.createTextNode(text));
  if (opts.action) {
    const b = document.createElement('button');
    b.textContent = opts.action.label;
    b.addEventListener('click', () => {
      el.classList.add('hidden');
      opts.action.run();
    });
    el.append(b);
  }
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), opts.ms ?? (opts.action ? 5000 : 1600));
}

let audioCtx = null;
function beep(strong) {
  if (!settings.sound) return;
  try {
    audioCtx ||= new AudioContext();
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.frequency.value = strong ? 1046 : 784;
    g.gain.setValueAtTime(0.0001, audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.25, audioCtx.currentTime + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + (strong ? 0.18 : 0.09));
    o.connect(g).connect(audioCtx.destination);
    o.start();
    o.stop(audioCtx.currentTime + 0.2);
  } catch {
    /* kein Audio */
  }
}

function feedback(name, kind) {
  beep(kind === 'strong');
  if (settings.vibrate) navigator.vibrate?.(kind === 'strong' ? 60 : 20);
  if (kind === 'strong') toast(`+1 ${name}`);
}

function showView(name) {
  $('scanner').classList.toggle('active', name === 'scanner');
  $('list').classList.toggle('active', name === 'list');
  // Eine vergessene Auswahl soll später nicht nur einen Teil kopieren
  if (name !== 'list') listView?.sel.clear();
  // In der Liste wird nicht gescannt
  pauseScanning('list', name !== 'scanner');
}

// Scannen anhalten, solange ein Menü offen ist. Dauert das länger, wird auch
// die Kamera freigegeben (Akku) und beim Zurückkehren neu gestartet.
const CAMERA_RELEASE_MS = 30000;
let releaseTimer = null;
let cameraReleased = false;
function pauseScanning(reason, on) {
  if (on) {
    scanner.setPaused(reason, true);
    if (!releaseTimer && camera.stream) {
      releaseTimer = setTimeout(() => {
        releaseTimer = null;
        if (!scanner.paused || !camera.stream) return;
        camera.stop();
        cameraReleased = true;
      }, CAMERA_RELEASE_MS);
    }
    return;
  }
  if (!scanner.pauses.has(reason)) return;
  const last = scanner.pauses.size === 1;
  if (last) {
    clearTimeout(releaseTimer);
    releaseTimer = null;
  }
  if (last && cameraReleased) {
    // Erst die Kamera wieder starten, dann weiterscannen
    startCamera()
      .catch((e) => toast(`Kamera nicht verfügbar: ${e.message || e}`))
      .finally(() => scanner.setPaused(reason, false));
    return;
  }
  scanner.setPaused(reason, false);
}

// ---------- App ----------
const collection = new Collection(localStorage);
const video = $('video');
const overlay = new Overlay($('overlay'), video);
const camera = new Camera(video);
let matcher = null;
const listView = new ListView({ collection, getMatcher: () => matcher, toast, isVisible: () => $('list').classList.contains('active') });

const scanner = new Scanner({
  video,
  overlay,
  collection,
  feedback,
  ui: {
    status: (t) => ($('status-chip').textContent = t),
    hint: (t) => {
      $('hint').classList.toggle('hidden', !t);
      if (t) $('hint').textContent = t;
    },
    last: (n) => ($('last-name').textContent = n),
  },
});
scanner.debug = settings.debug;
scanner.setPhysical(settings.physical !== false);

function updateCounter() {
  const t = collection.total, d = collection.distinct;
  $('counter').textContent = `${t} ${t === 1 ? 'Karte' : 'Karten'} · ${d} verschieden`;
  $('btn-undo').disabled = !collection.history.length;
}
collection.onChange(updateCounter);
updateCounter();

function applyMode(mode) {
  settings.mode = mode;
  saveSettings();
  scanner.setMode(mode);
  $('mode-spread').classList.toggle('active', mode === 'spread');
  $('mode-stack').classList.toggle('active', mode === 'stack');
  $('mode-spread').setAttribute('aria-selected', mode === 'spread');
  $('mode-stack').setAttribute('aria-selected', mode === 'stack');
  $('btn-plus').classList.toggle('hidden', mode !== 'stack');
  $('btn-undo').textContent = mode === 'stack' ? 'Rückgängig' : 'Neue Auslage';
  $('btn-undo').disabled = mode === 'stack' ? !collection.history.length : false;
}

$('mode-spread').addEventListener('click', () => applyMode('spread'));
$('mode-stack').addEventListener('click', () => applyMode('stack'));
$('btn-list').addEventListener('click', () => showView('list'));
$('btn-start-list').addEventListener('click', () => showView('list'));
$('btn-back').addEventListener('click', () => showView('scanner'));
$('btn-plus').addEventListener('click', () => {
  const n = scanner.repeatLast();
  if (!n) toast('Noch keine Karte gezählt');
});
$('btn-undo').addEventListener('click', () => {
  if (scanner.mode === 'spread') {
    scanner.finishSpread();
    toast('Neue Auslage – bisherige Karten übernommen');
    return;
  }
  const u = collection.undo();
  if (u) toast(`Rückgängig: ${u.name}`);
});
collection.onChange(() => {
  if (scanner.mode === 'stack') $('btn-undo').disabled = !collection.history.length;
  else $('btn-undo').disabled = false;
});

// Beim Verlassen der App die Live-Zählung übernehmen (Tracking-Kontext geht verloren)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') scanner.finishSpread();
});

// Taschenlampe + Zoom
$('btn-torch').addEventListener('click', async () => {
  const on = $('btn-torch').getAttribute('aria-pressed') !== 'true';
  if (await camera.setTorch(on)) $('btn-torch').setAttribute('aria-pressed', String(on));
});
$('zoom').addEventListener('input', (e) => camera.setZoom(Number(e.target.value)));

function applyCameraInfo(info) {
  $('btn-torch').classList.toggle('hidden', !info.torch);
  $('btn-torch').setAttribute('aria-pressed', 'false');
  const z = $('zoom');
  z.classList.toggle('hidden', !info.zoom || info.zoom.max <= info.zoom.min);
  if (info.zoom) Object.assign(z, { min: info.zoom.min, max: Math.min(info.zoom.max, 10), step: info.zoom.step, value: info.zoom.value });
}

async function startCamera() {
  cameraReleased = false;
  const height = Number(settings.resolution);
  // Ohne eigene Wahl in den Einstellungen: Standardkamera ("camera2 2"), falls vorhanden.
  // Die Namen kennt der Browser erst nach der Kamera-Erlaubnis.
  const deviceId = settings.camera || pickDefaultCamera(await Camera.listCameras())?.id || null;
  let info = await camera.start({ deviceId, height });
  if (!settings.camera && !deviceId) {
    const pref = pickDefaultCamera(await Camera.listCameras());
    if (pref && pref.id !== info.deviceId) info = await camera.start({ deviceId: pref.id, height });
  }
  applyCameraInfo(info);
  scanner.info.camera = info;
  // Nach der Erlaubnis sind die Kamera-Namen bekannt
  await fillCameraSelect(info.deviceId);
  renderHwInfo();
  return info;
}

async function fillCameraSelect(activeId) {
  const sel = $('set-camera');
  const cams = await Camera.listCameras();
  sel.innerHTML = '';
  const pref = pickDefaultCamera(cams);
  for (const c of cams) {
    const o = document.createElement('option');
    o.value = c.id;
    o.textContent = c === pref ? `${c.label} (Standard)` : c.label;
    if (c.id === (settings.camera || activeId)) o.selected = true;
    sel.appendChild(o);
  }
}

$('btn-start').addEventListener('click', async () => {
  $('btn-start').disabled = true;
  audioCtx ||= new AudioContext();
  try {
    await startCamera();
    $('start').classList.add('hidden');
    scanner.start();
  } catch (e) {
    $('load-text').textContent = `Kamera nicht verfügbar: ${e.message || e}`;
    $('btn-start').disabled = false;
  }
});

// ---------- Einstellungen ----------
const dlg = $('settings');
$('btn-settings').addEventListener('click', () => {
  renderHwInfo();
  pauseScanning('settings', true);
  dlg.showModal();
});
dlg.addEventListener('close', () => pauseScanning('settings', false));
$('set-resolution').value = settings.resolution;
$('set-backend').value = settings.backend;
$('set-physical').checked = scanner.physical;
$('set-physical').addEventListener('change', (e) => {
  settings.physical = e.target.checked;
  saveSettings();
  scanner.setPhysical(settings.physical);
});
$('set-sound').checked = settings.sound;
$('set-vibrate').checked = settings.vibrate;
$('set-debug').checked = settings.debug;
$('set-singleton').checked = settings.singleton;
// Commander-Modus: jede Karte höchstens einmal (Standardländer und Karten
// wie "Relentless Rats" beliebig oft, laut cards.json)
let multi = null;
const applySingleton = () => (scanner.deckLimit = settings.singleton ? deckLimitFor(multi) : null);
applySingleton();
$('set-singleton').addEventListener('change', (e) => {
  settings.singleton = e.target.checked;
  saveSettings();
  applySingleton();
});
$('set-camera').addEventListener('change', async (e) => {
  settings.camera = e.target.value;
  saveSettings();
  if (camera.stream) await startCamera().catch((err) => toast(String(err.message || err)));
});
$('set-resolution').addEventListener('change', async (e) => {
  settings.resolution = e.target.value;
  saveSettings();
  if (camera.stream) await startCamera().catch((err) => toast(String(err.message || err)));
});
$('set-backend').addEventListener('change', (e) => {
  settings.backend = e.target.value;
  saveSettings();
  toast('Backend wird beim nächsten Start verwendet – lade neu …');
  setTimeout(() => location.reload(), 900);
});
for (const k of ['sound', 'vibrate', 'debug'])
  $(`set-${k}`).addEventListener('change', (e) => {
    settings[k] = e.target.checked;
    saveSettings();
    scanner.debug = settings.debug;
  });

function renderHwInfo() {
  const o = scanner.info.ocr || {};
  const c = scanner.info.camera || {};
  const lines = [
    `OCR-Backend: ${o.backend || '–'}${o.ms ? ` (Start ${o.ms} ms)` : ''}`,
    `WebGPU: ${'gpu' in navigator ? 'ja' : 'nein'} · FP16-Shader: ${o.f16 ? 'ja' : 'nein'}`,
    `WebNN (NPU): ${'ml' in navigator ? 'verfügbar' : 'nicht freigeschaltet'}`,
    `CPU-Threads: ${o.threads || '–'} von ${navigator.hardwareConcurrency || '?'} · isoliert: ${self.crossOriginIsolated ? 'ja' : 'nein'}`,
    `Kamera: ${c.width ? `${c.width}×${c.height}` : '–'} ${c.label || ''}`,
    `Taschenlampe: ${c.torch ? 'ja' : 'nein'} · Zoom: ${c.zoom ? `${c.zoom.min}–${c.zoom.max}×` : 'nein'}`,
  ];
  if (o.errors?.length) lines.push('', 'Übersprungen:', ...o.errors);
  $('hw-info').textContent = lines.join('\n');
}

// ---------- Start ----------
async function boot() {
  applyMode(settings.mode);
  setupServiceWorker();
  const cardsUrl = `${BASE}data/cards.json`;
  const bar = $('load-progress').firstElementChild;
  const step = (p, text) => {
    bar.style.width = `${p}%`;
    $('load-text').textContent = text;
  };
  step(10, 'Lade Kartendatenbank …');
  const cardsPromise = fetch(cardsUrl)
    .then((r) => r.json())
    .then((d) => {
      // manuelle Eingabe: auch Vanguard-, Ebenen- und Komplott-Karten
      matcher = new CardMatcher([...d.cards, ...(d.extra || []).map((n) => [n])]);
      multi = d.multi || null;
      applySingleton();
      $('about').textContent = `${d.cards.length.toLocaleString('de')} Kartennamen (Stand ${d.updated.slice(0, 10)}) · App-Build ${__BUILD_DATE__} · Kartendaten: Scryfall · OCR: PaddleOCR (Apache-2.0)`;
    });
  step(25, 'Lade Texterkennung (einmalig ~15–35 MB) …');
  try {
    const info = await scanner.initWorkers({
      base: BASE,
      version: VERSION,
      backend: settings.backend,
      cardsUrl,
      onProgress: (t) => step(70, t),
    });
    await cardsPromise;
    step(100, `Bereit – ${{ webnn: 'NPU (WebNN)', 'webgpu-fp16': 'GPU (WebGPU, FP16)', webgpu: 'GPU (WebGPU)', wasm: `CPU (${info.threads} Threads)` }[info.backend]}`);
    $('status-chip').textContent = `Bereit · ${info.backend}`;
    $('btn-start').disabled = false;
    renderHwInfo();
  } catch (e) {
    console.error(e);
    step(100, `Fehler beim Laden: ${e.message || e}`);
  }
}

// Für das Sicherheitsnetz in index.html: Oberfläche ist eingerichtet
window.__mtgBooted = true;
boot();

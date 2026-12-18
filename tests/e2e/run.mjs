// E2E-Test mit Chromiums Fake-Kamera.
// Voraussetzungen: npm run build, Testvideos (python tests/e2e/make_videos.py <ordner>)
// Nutzung: node tests/e2e/run.mjs [spread|spread-gap|spread-blank|spread-text|spread-dense|lands|spread-close|stack|stack-hard|list|smoke|<eigenes>] [video-ordner]
//   spread-gap/-blank: zwei Gruppen mit leerer Fläche dazwischen (Filz bzw. einfarbig)
//   lands: Standardländer (Typzeile darf nicht als Karte zählen)
//   spread-close: Nahaufnahme, immer nur eine Karte im Bild (Drift)
//   list: Bedienung der Kartenliste (Mehrfachauswahl, Tastatur, Touch), ohne Video
//   <eigenes>: beliebiges <name>.y4m + <name>.expected.json im Ordner (z. B. ein
//   umgewandeltes Handyvideo, s. docs/TESTPLAN.md); beginnt der Name mit
//   "stack", läuft der Stapel-Modus, sonst Ausbreiten
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { listChecks } from './list-checks.mjs';

// Playwright lokal oder global (NODE_PATH) laden
const { chromium } = await import('playwright').catch(() => createRequire(import.meta.url)('playwright'));

const scenario = process.argv[2] || 'stack';
const dir = resolve(process.argv[3] || 'tests/e2e/.cache');
const shots = resolve(process.env.SHOTS || join(dir, 'shots'));
mkdirSync(shots, { recursive: true });
const PORT = 4173 + Math.floor(Math.random() * 500);
const URL_ = `http://127.0.0.1:${PORT}/mtg_scanner/`;

const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], { stdio: 'pipe' });
await new Promise((r) => {
  server.stdout.on('data', (d) => d.toString().includes('Local') && r());
  setTimeout(r, 5000);
});

const video = scenario === 'smoke' || scenario === 'list' ? null : join(dir, `${scenario}.y4m`);
if (video && !existsSync(video)) throw new Error(`Video fehlt: ${video}`);
const stackMode = scenario.startsWith('stack');

// Dauer: aus <name>.duration.json oder aus Kopf und Größe des y4m-Videos
function duration() {
  const f = join(dir, `${scenario}.duration.json`);
  if (existsSync(f)) return JSON.parse(readFileSync(f, 'utf8'));
  const buf = readFileSync(video);
  const head = buf.subarray(0, buf.indexOf(10)).toString();
  const w = Number(/ W(\d+)/.exec(head)[1]), h = Number(/ H(\d+)/.exec(head)[1]);
  const [num, den] = / F(\d+):(\d+)/.exec(head).slice(1).map(Number);
  const frames = Math.floor((buf.length - head.length - 1) / (6 + (w * h * 3) / 2));
  const s = (frames * den) / num;
  return { content_s: s, total_s: s };
}
const args = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--enable-unsafe-webgpu', '--autoplay-policy=no-user-gesture-required'];
if (video) args.push(`--use-file-for-fake-video-capture=${video}`);
const browser = await chromium.launch({ args });
const page = await browser.newPage({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 1 });
// Headless-Chromium hat nur eine Software-GPU: standardmäßig CPU-Backend testen
const backend = process.env.BACKEND || 'wasm';
// TRACE=datei: Debug-Modus an und alle Debug-Ausgaben in die Datei schreiben
const trace = process.env.TRACE;
// SINGLETON=1: Commander-Modus (jede Karte höchstens einmal)
const singleton = !!process.env.SINGLETON;
await page.addInitScript(([b, debug, singleton]) => {
  // TRACE: Eingaben des Ausbreiten-Zählers mitschreiben (zum Nachspielen in Node)
  if (debug) globalThis.__SPREAD_TRACE = true;
  const k = 'mtg-scanner.settings.v1';
  const s = JSON.parse(localStorage.getItem(k) || '{}');
  if (s.backend !== b || !!s.debug !== debug || !!s.singleton !== singleton) localStorage.setItem(k, JSON.stringify({ ...s, backend: b, debug, singleton }));
}, [backend, !!trace, singleton]);
const logs = [];
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
let ok = false;
try {
  await page.goto(URL_);
  // Erster Besuch: Service Worker übernimmt und lädt einmal neu (Cross-Origin-Isolation)
  await page.waitForFunction(() => self.crossOriginIsolated, null, { timeout: 30000 }).catch(() => logs.push('WARN: nicht isoliert'));
  if (scenario === 'list') ok = await listChecks(page, { shots, origin: URL_ });
  else {
    await page.waitForSelector('#btn-start:not([disabled])', { timeout: 180000 });
    console.log('Status:', await page.textContent('#load-text'));
    if (scenario !== 'smoke') {
      await page.click(stackMode ? '#mode-stack' : '#mode-spread');
      await page.click('#btn-start');
      const t0 = Date.now();
      // Stapel: einmal durch; Ausbreiten: Video läuft ~3× hin und her (Schleifen
      // und Tracking-Sprünge am Videoende dürfen nichts doppelt zählen);
      // Lücken-Videos: 2× (viermal über die leere Fläche)
      const d = duration();
      const dur = stackMode ? d.content_s + 3 : scenario === 'spread' ? d.total_s * 3 : d.total_s * 2;
      const pauseAt = scenario === 'spread' ? dur * 0.4 : Infinity;
      let pauseFail = null;
      let i = 0;
      while ((Date.now() - t0) / 1000 < dur) {
        // Mitten im Scan die Liste öffnen: dort darf nichts gezählt werden
        if ((Date.now() - t0) / 1000 >= pauseAt && pauseFail === null) {
          await page.click('#btn-list');
          const before = await page.textContent('#counter');
          await page.waitForTimeout(4000);
          const after = await page.textContent('#counter');
          const videoPaused = await page.$eval('#video', (v) => v.paused);
          pauseFail = before !== after || !videoPaused ? `Liste offen: Zähler ${before} -> ${after}, Video angehalten: ${videoPaused}` : '';
          console.log(`Pause in der Liste: ${pauseFail || `ok (Zähler blieb bei ${after}, Video angehalten)`}`);
          await page.click('#btn-back');
        }
        await page.waitForTimeout(2000);
        const status = await page.textContent('#status-chip');
        const counter = await page.textContent('#counter');
        console.log(`${((Date.now() - t0) / 1000).toFixed(0)}s  ${counter}  |  ${status}`);
        if (i++ % 3 === 0) await page.screenshot({ path: join(shots, `${scenario}-${String(i).padStart(2, '0')}.png`) });
      }
      if (!stackMode) await page.click('#btn-undo'); // "Neue Auslage" = übernehmen
      await page.click('#btn-list');
      const text = await page.textContent('#export-preview');
      await page.screenshot({ path: join(shots, `${scenario}-list.png`) });
      console.log('--- Export ---\n' + text);
      const got = Object.fromEntries(text.split('\n').filter(Boolean).map((l) => { const m = /^(\d+) (.*)$/.exec(l); return [m[2], Number(m[1])]; }));
      const want = JSON.parse(readFileSync(join(dir, `${scenario}.expected.json`), 'utf8'));
      const diff = [...new Set([...Object.keys(got), ...Object.keys(want)])].filter((n) => got[n] !== want[n]).map((n) => `${n}: erkannt ${got[n] || 0}, erwartet ${want[n] || 0}`);
      if (pauseFail) diff.push(pauseFail);
      console.log(diff.length ? 'ABWEICHUNGEN:\n' + diff.join('\n') : 'ERGEBNIS: exakt richtig');
      ok = diff.length === 0;
    } else ok = true;
  }
} finally {
  console.log('--- Konsole ---\n' + logs.filter((l) => !l.includes('[debug]')).slice(-40).join('\n'));
  if (trace) writeFileSync(trace, logs.join('\n'));
  await browser.close();
  server.kill();
}
process.exit(ok ? 0 : 1);

// Titel-Benchmark: echte OCR (gebaute App, OCR-Worker) auf Standbildern.
// Voraussetzungen: npm run build, Bilder (python tests/e2e/make_videos.py <ordner> titles)
// Nutzung: node tests/e2e/titles.mjs [ordner] [json-ausgabe]
//
// Gemeldet wird je Bild, welche Namen erkannt wurden:
//  - falsch:  Name, der nicht im Bild liegt (z. B. "Forest" aus einer Typzeile).
//             "zählt" heißt: würde eine Karte anlegen bzw. bestätigen. Gefährdete
//             Namen (cards.json: risky) ohne Lage-Nachweis tun das nicht.
//  - verpasst: Karte im Bild, deren Name nicht (zählend) erkannt wurde
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const { chromium } = await import('playwright').catch(() => createRequire(import.meta.url)('playwright'));

const dir = resolve(process.argv[2] || 'tests/e2e/.cache', 'titles');
const outFile = process.argv[3] || null;
const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
const PORT = 4173 + Math.floor(Math.random() * 500);
const URL_ = `http://127.0.0.1:${PORT}/mtg_scanner/`;

const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], { stdio: 'pipe' });
await new Promise((r) => {
  server.stdout.on('data', (d) => d.toString().includes('Local') && r());
  setTimeout(r, 5000);
});
const browser = await chromium.launch();
const page = await browser.newPage();
const backend = process.env.BACKEND || 'wasm';
let exitCode = 1;
try {
  await page.goto(URL_);
  await page.waitForFunction(() => self.crossOriginIsolated, null, { timeout: 30000 }).catch(() => console.log('WARN: nicht isoliert'));
  await page.waitForSelector('#btn-start:not([disabled])', { timeout: 180000 });
  // eigener OCR-Worker mit denselben Dateien wie die App
  const info = await page.evaluate(async (b) => {
    const res = performance.getEntriesByType('resource').map((e) => e.name);
    const workerUrl = res.find((n) => /ocr\.worker[^/]*\.js/.test(n));
    const vis = res.find((n) => n.includes('vision.worker.js'));
    const version = vis ? new URL(vis).searchParams.get('v') || '' : '';
    const base = new URL('./', location.href).pathname;
    const w = new Worker(workerUrl, { type: 'module' });
    const ready = await new Promise((r, j) => {
      w.onmessage = (e) => (e.data.type === 'ready' ? r(e.data) : e.data.type === 'error' && j(new Error(e.data.message)));
      w.postMessage({ type: 'init', base, version, backend: b, cardsUrl: `${base}data/cards.json?v=${version}`, detShape: [736, 1280] });
    });
    const cards = await (await fetch(`${base}data/cards.json?v=${version}`)).json();
    globalThis.__bench = { w, risky: new Set(cards.risky || []) };
    return { backend: ready.backend, risky: (cards.risky || []).length };
  }, backend);
  console.log(`OCR bereit (${info.backend}), ${info.risky} gefährdete Namen`);

  const results = [];
  const sum = { images: 0, wrong: 0, wrongCounting: 0, missed: 0, missedCounting: 0 };
  for (const m of manifest) {
    const b64 = readFileSync(join(dir, m.file)).toString('base64');
    const r = await page.evaluate(async (data) => {
      const { w, risky } = globalThis.__bench;
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
      const msg = await new Promise((res) => {
        w.onmessage = (e) => (e.data.type === 'result' || e.data.type === 'error') && res(e.data);
        w.postMessage({ type: 'frame', id: 1, bitmap, longSide: 1280, maxCandidates: 40, debug: true, t: 0 }, [bitmap]);
      });
      if (msg.type === 'error') return { error: msg.message };
      // zählend: nicht gefährdet, oder mit Lage-Nachweis
      const dets = msg.detections.map((d) => ({ name: d.name, text: d.text, conf: +d.conf.toFixed(2), layout: d.layout ?? null, risky: d.risky ?? risky.has(d.name), rect: d.rect }));
      return { dets, lines: msg.debugLines, reads: msg.debugReads, tokens: msg.tokens };
    }, b64);
    if (r.error) throw new Error(`${m.file}: ${r.error}`);
    const want = new Set(Object.keys(m.expected));
    const counting = (d) => !d.risky || !!d.layout;
    // falsch: Name liegt nicht im Bild, oder öfter erkannt als er daliegt
    // (z. B. "Forest" aus der Typzeile "Basic Land — Forest" einer Forest)
    const seen = new Map();
    r.dets.sort((a, b) => (counting(b) ? 1 : 0) - (counting(a) ? 1 : 0)); // zählende zuerst
    const wrong = r.dets.filter((d) => {
      seen.set(d.name, (seen.get(d.name) || 0) + 1);
      return !want.has(d.name) || seen.get(d.name) > m.expected[d.name];
    });
    const missed = [...want].filter((n) => !r.dets.some((d) => d.name === n));
    const missedC = [...want].filter((n) => !r.dets.some((d) => d.name === n && counting(d)));
    sum.images++;
    sum.wrong += wrong.length;
    sum.wrongCounting += wrong.filter(counting).length;
    sum.missed += missed.length;
    sum.missedCounting += missedC.length;
    const fmt = (d) => `${d.name} ("${d.text}"${d.risky ? (d.layout ? `, gefährdet, Nachweis ${d.layout}` : ', gefährdet, ohne Nachweis') : ''})`;
    if (wrong.length || missedC.length)
      console.log(`${m.file}: ${wrong.length ? 'falsch ' + wrong.map(fmt).join(', ') : ''}${wrong.length && missedC.length ? ' | ' : ''}${missedC.length ? 'verpasst ' + missedC.join(', ') : ''}`);
    results.push({ ...m, ...r, wrong: wrong.map((d) => d.name), missed, missedCounting: missedC });
  }
  console.log(
    `\n${sum.images} Bilder: falsche Namen ${sum.wrong} (davon zählend ${sum.wrongCounting}), verpasste Karten ${sum.missed} (zählend verpasst ${sum.missedCounting})`,
  );
  if (outFile) writeFileSync(outFile, JSON.stringify({ sum, results }, null, 1));
  exitCode = 0;
} catch (e) {
  console.error(e);
} finally {
  await browser.close();
  server.kill();
  process.exit(exitCode);
}

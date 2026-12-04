// Bedienung der Kartenliste im echten Browser: Strg/Shift-Klick, Tastatur,
// langes Drücken (Touch), Sammelaktionen, Rückgängig, Kopieren der Auswahl.
import { join } from 'node:path';

const KEY = 'mtg-scanner.collection.v1';
const SEED = [
  ['Brainstorm', 1],
  ['Counterspell', 2],
  ['Dark Ritual', 1],
  ['Lightning Bolt', 4],
  ['Ponder', 1],
  ['Sol Ring', 1],
];

export async function listChecks(page, { shots, origin }) {
  const fails = [];
  const check = (label, got, want) => {
    const a = JSON.stringify(got), b = JSON.stringify(want);
    console.log(`${a === b ? 'ok  ' : 'FEHLER'} ${label}${a === b ? '' : `\n      erhalten: ${a}\n      erwartet: ${b}`}`);
    if (a !== b) fails.push(label);
  };
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(origin).origin });
  await page.evaluate(([k, seed]) => localStorage.setItem(k, JSON.stringify({ entries: seed.map(([n, c]) => [n, c, 0]) })), [KEY, SEED]);
  await page.reload();
  await page.waitForSelector('#btn-start-list');
  await page.click('#btn-start-list');
  await page.waitForSelector('#entries li');

  const row = (name) => `#entries li[data-name="${name}"]`;
  const nameBtn = (name) => `${row(name)} .name`;
  const selected = () => page.$$eval('#entries li.selected', (els) => els.map((e) => e.dataset.name));
  const counts = () => page.$$eval('#entries li', (els) => Object.fromEntries(els.map((e) => [e.dataset.name, Number(e.querySelector('.qty span').textContent)])));
  const visible = (sel) => page.$eval(sel, (e) => !e.classList.contains('hidden'));

  // Touch-Gesten über Pointer-Events nachstellen
  const touch = async (name, hold) => {
    await page.$eval(
      nameBtn(name),
      async (el, hold) => {
        const r = el.getBoundingClientRect();
        const o = { bubbles: true, cancelable: true, pointerType: 'touch', isPrimary: true, clientX: r.x + 20, clientY: r.y + r.height / 2 };
        el.dispatchEvent(new PointerEvent('pointerdown', o));
        await new Promise((res) => setTimeout(res, hold));
        el.dispatchEvent(new PointerEvent('pointerup', o));
        el.dispatchEvent(new PointerEvent('click', o));
      },
      hold,
    );
  };
  const longPress = (name) => touch(name, 600);
  const tap = (name) => touch(name, 60);

  // 1. Ohne Auswahl: Antippen des Namens öffnet die Korrektur
  await page.click(nameBtn('Counterspell'));
  check('Antippen ohne Auswahl öffnet Umbenennen', await page.$$eval('#entries .name-input', (e) => e.length), 1);
  await page.keyboard.press('Escape');
  check('Esc bricht Umbenennen ab', await page.$$eval('#entries .name-input', (e) => e.length), 0);

  // 2. Maus: Strg / Shift / Strg+Shift
  await page.click(nameBtn('Counterspell'), { modifiers: ['Control'] });
  check('Strg+Klick wählt aus', await selected(), ['Counterspell']);
  check('Auswahl-Leiste sichtbar, Eingabezeile ausgeblendet', [await visible('#sel-bar'), await visible('#add-row')], [true, false]);
  await page.click(nameBtn('Ponder'), { modifiers: ['Shift'] });
  check('Shift+Klick wählt Bereich', await selected(), ['Counterspell', 'Dark Ritual', 'Lightning Bolt', 'Ponder']);
  await page.click(nameBtn('Dark Ritual'), { modifiers: ['Control'] });
  check('Strg+Klick entfernt einzelnen', await selected(), ['Counterspell', 'Lightning Bolt', 'Ponder']);
  await page.click(nameBtn('Sol Ring'), { modifiers: ['Control', 'Shift'] });
  check('Strg+Shift+Klick fügt Bereich hinzu', await selected(), ['Counterspell', 'Dark Ritual', 'Lightning Bolt', 'Ponder', 'Sol Ring']);
  check('Vorschau zeigt nur die Auswahl', await page.textContent('#export-preview'), '2 Counterspell\n1 Dark Ritual\n4 Lightning Bolt\n1 Ponder\n1 Sol Ring');
  check('Kopf-Kästchen "teilweise"', await page.getAttribute('#btn-select-all', 'aria-checked'), 'mixed');
  await page.screenshot({ path: join(shots, 'list-selection.png') });
  await page.click(nameBtn('Brainstorm'));
  check('Klick ohne Taste wählt nur diesen', await selected(), ['Brainstorm']);

  // 3. Tastatur
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+ArrowDown');
  check('Shift+Pfeil erweitert', await selected(), ['Brainstorm', 'Counterspell', 'Dark Ritual']);
  await page.click('#sel-plus');
  check('+1 für die Auswahl', await counts(), { Brainstorm: 2, Counterspell: 3, 'Dark Ritual': 2, 'Lightning Bolt': 4, Ponder: 1, 'Sol Ring': 1 });
  check('Auswahl bleibt nach +1', await selected(), ['Brainstorm', 'Counterspell', 'Dark Ritual']);
  await page.keyboard.press('Delete');
  check('Entf löscht die Auswahl', Object.keys(await counts()), ['Lightning Bolt', 'Ponder', 'Sol Ring']);
  check('Toast mit Rückgängig', await page.$eval('#toast', (e) => [!e.classList.contains('hidden'), e.querySelector('button')?.textContent]), [true, 'Rückgängig']);
  await page.click('#toast button');
  check('Rückgängig stellt alle wieder her', await counts(), { Brainstorm: 2, Counterspell: 3, 'Dark Ritual': 2, 'Lightning Bolt': 4, Ponder: 1, 'Sol Ring': 1 });
  await page.keyboard.press('Control+a');
  check('Strg+A wählt alles', (await selected()).length, 6);
  check('Kopf-Kästchen "alle"', await page.getAttribute('#btn-select-all', 'aria-checked'), 'true');
  await page.keyboard.press('Escape');
  check('Esc hebt Auswahl auf', await selected(), []);
  check('Auswahl-Leiste wieder weg', await visible('#sel-bar'), false);
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowDown');
  for (let i = 0; i < 3; i++) await page.keyboard.press('Control+ArrowDown');
  await page.keyboard.press(' ');
  check('Strg+Pfeil bewegt nur den Fokus, Leertaste schaltet um', await selected(), ['Counterspell', 'Ponder']);
  await page.keyboard.press('Escape');

  // 4. Touch: langes Drücken = Auswahl starten / Bereich, Tippen = umschalten
  await longPress('Lightning Bolt');
  check('Langes Drücken startet Auswahl', await selected(), ['Lightning Bolt']);
  await tap('Sol Ring');
  check('Tippen fügt hinzu', await selected(), ['Lightning Bolt', 'Sol Ring']);
  await longPress('Counterspell');
  check('Zweites langes Drücken wählt Bereich dazu', await selected(), ['Counterspell', 'Dark Ritual', 'Lightning Bolt', 'Ponder', 'Sol Ring']);
  await tap('Ponder');
  check('Tippen entfernt', await selected(), ['Counterspell', 'Dark Ritual', 'Lightning Bolt', 'Sol Ring']);
  check('Kein Umbenennen im Auswahlmodus', await page.$$eval('#entries .name-input', (e) => e.length), 0);

  // 5. Kopieren der Auswahl bzw. der ganzen Liste
  await page.click('#btn-copy');
  check('Kopieren nimmt nur die Auswahl', await page.evaluate(() => navigator.clipboard.readText()), '3 Counterspell\n2 Dark Ritual\n4 Lightning Bolt\n1 Sol Ring');
  await page.click('#sel-clear');
  await page.click('#btn-copy');
  check('Ohne Auswahl wird alles kopiert', await page.evaluate(() => navigator.clipboard.readText()), '2 Brainstorm\n3 Counterspell\n2 Dark Ritual\n4 Lightning Bolt\n1 Ponder\n1 Sol Ring');
  check('Kopier-Toast sichtbar', await page.$eval('#toast', (e) => e.textContent.startsWith('13 Karten kopiert')), true);

  // 6. Verlassen der Liste hebt die Auswahl auf
  await page.click(nameBtn('Ponder'), { modifiers: ['Control'] });
  await page.click('#btn-back');
  await page.click('#btn-start-list').catch(() => page.click('#btn-list'));
  check('Auswahl nach Verlassen aufgehoben', await selected(), []);
  await page.screenshot({ path: join(shots, 'list-after.png') });

  console.log(fails.length ? `ERGEBNIS: ${fails.length} Fehler` : 'ERGEBNIS: alle Prüfungen bestanden');
  return fails.length === 0;
}

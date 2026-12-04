// Kartenliste: Anzahl ändern, Namen korrigieren (mit Vorschlägen), Kopieren/Teilen,
// Mehrfachauswahl (Strg/Shift + Klick, langes Drücken, Tastatur)

import { Selection } from '../lib/selection.js';
import { toMoxfield } from '../lib/collection.js';

const LONG_PRESS_MS = 450;
const MOVE_TOLERANCE = 10;

export class ListView {
  constructor({ collection, getMatcher, toast, isVisible = () => true }) {
    this.c = collection;
    this.getMatcher = getMatcher;
    this.toast = toast;
    this.isVisible = isVisible;
    const $ = (id) => document.getElementById(id);
    this.el = {
      entries: $('entries'),
      empty: $('list-empty'),
      hint: $('sel-hint'),
      summary: $('list-summary'),
      preview: $('export-preview'),
      addRow: $('add-row'),
      addInput: $('add-input'),
      suggestions: $('add-suggestions'),
      selBar: $('sel-bar'),
      selCount: $('sel-count'),
      selectAll: $('btn-select-all'),
      copy: $('btn-copy'),
      share: $('btn-share'),
      clear: $('btn-clear'),
    };
    this.fresh = null;
    this.sel = new Selection();
    this.sel.onChange(() => this.applySelection());
    this.pointerType = 'mouse';
    this.press = null; // laufendes langes Drücken
    this.suppressClick = false;

    this.el.copy.addEventListener('click', () => this.copy());
    this.el.share.addEventListener('click', () => this.share());
    this.el.clear.addEventListener('click', () => {
      if (this.c.total && confirm('Liste wirklich leeren?')) this.c.clear();
    });
    $('btn-add').addEventListener('click', () => this.addFromInput());
    this.el.addInput.addEventListener('keydown', (e) => e.key === 'Enter' && this.addFromInput());
    this.el.addInput.addEventListener('input', () => this.suggest(this.el.addInput.value, this.el.suggestions));
    if (!navigator.share) this.el.share.classList.add('hidden');

    // Auswahl-Leiste
    this.el.selectAll.addEventListener('click', () => this.sel.toggleAll());
    $('sel-clear').addEventListener('click', () => this.sel.clear());
    $('sel-minus').addEventListener('click', () => this.adjustSelected(-1));
    $('sel-plus').addEventListener('click', () => this.adjustSelected(1));
    $('sel-delete').addEventListener('click', () => this.deleteSelected());

    this.bindPointer();
    document.addEventListener('keydown', (e) => this.onKey(e));

    this.c.onChange(() => this.render());
    this.render();
  }

  // ---------- Darstellung ----------

  visibleEntries() {
    return this.c
      .entries()
      .filter((e) => e.count > 0)
      .sort((a, b) => a.name.localeCompare(b.name, 'en'));
  }

  render() {
    const entries = this.visibleEntries();
    const total = entries.reduce((s, e) => s + e.count, 0);
    this.el.summary.textContent = `${total} ${total === 1 ? 'Karte' : 'Karten'} · ${entries.length} verschieden`;
    this.el.empty.classList.toggle('hidden', entries.length > 0);
    this.el.hint.classList.toggle('hidden', entries.length < 2);
    this.el.selectAll.disabled = entries.length === 0;
    if (this.editing) return; // nicht unter dem Finger neu aufbauen
    const ul = this.el.entries;
    ul.innerHTML = '';
    for (const e of entries) {
      const li = document.createElement('li');
      li.setAttribute('role', 'option');
      li.dataset.name = e.name;
      if (e.name === this.fresh) li.classList.add('fresh');
      li.innerHTML = `<span class="check" aria-hidden="true"></span><div class="qty"><button aria-label="weniger">−</button><span></span><button aria-label="mehr">+</button></div><button class="name" tabindex="-1"></button>`;
      li.querySelector('.qty span').textContent = e.count;
      const nameBtn = li.querySelector('.name');
      nameBtn.textContent = e.name;
      nameBtn.title = 'Antippen zum Korrigieren · lange drücken zum Auswählen';
      const [minus, plus] = li.querySelectorAll('.qty button');
      minus.addEventListener('click', () => this.c.add(e.name, -1));
      plus.addEventListener('click', () => this.c.add(e.name, 1));
      ul.appendChild(li);
    }
    this.fresh = null;
    this.sel.setKeys(entries.map((e) => e.name)); // löst ggf. applySelection aus
    this.applySelection();
  }

  rowFor(name) {
    return [...this.el.entries.children].find((li) => li.dataset.name === name) || null;
  }

  // Auswahlzustand auf die Zeilen, Leisten und Knöpfe übertragen (ohne Neuaufbau)
  applySelection() {
    const s = this.sel;
    const active = s.active;
    for (const li of this.el.entries.children) {
      const on = s.has(li.dataset.name);
      li.classList.toggle('selected', on);
      li.setAttribute('aria-selected', on ? 'true' : 'false');
      li.classList.toggle('lead', li.dataset.name === s.lead);
    }
    this.el.entries.classList.toggle('selecting', active);
    this.el.selBar.classList.toggle('hidden', !active);
    this.el.addRow.classList.toggle('hidden', active);
    this.el.clear.classList.toggle('hidden', active);
    const n = s.size;
    const cards = s.values.reduce((sum, name) => sum + this.c.get(name), 0);
    const [title, sub] = this.el.selCount.children;
    title.textContent = `${n} ausgewählt`;
    sub.textContent = `${cards} ${cards === 1 ? 'Karte' : 'Karten'}`;
    const all = n > 0 && n === s.keys.length;
    this.el.selectAll.setAttribute('aria-checked', all ? 'true' : n ? 'mixed' : 'false');
    this.el.selectAll.title = all ? 'Auswahl aufheben' : 'Alle auswählen (Strg+A)';
    this.el.copy.textContent = active ? `Auswahl kopieren` : 'Kopieren';
    this.el.share.textContent = active ? `Auswahl teilen` : 'Teilen';
    this.el.preview.textContent = this.exportText();
  }

  // ---------- Zeiger: Klick, Strg/Shift, langes Drücken ----------

  bindPointer() {
    const ul = this.el.entries;
    ul.addEventListener('pointerdown', (e) => {
      this.pointerType = e.pointerType || 'mouse';
      this.suppressClick = false; // neue Geste
      ul.classList.remove('kbd');
      const li = e.target.closest('li');
      if (!li || e.target.closest('.qty') || this.editing) return;
      if (this.pointerType === 'mouse') return; // Maus: Strg/Shift statt langem Drücken
      clearTimeout(this.press?.timer);
      this.press = {
        x: e.clientX,
        y: e.clientY,
        timer: setTimeout(() => {
          this.press = null;
          this.suppressClick = true;
          this.sel.longPress(li.dataset.name);
          navigator.vibrate?.(20);
        }, LONG_PRESS_MS),
      };
    });
    const cancel = () => {
      if (this.press) clearTimeout(this.press.timer);
      this.press = null;
    };
    ul.addEventListener('pointermove', (e) => {
      if (this.press && Math.hypot(e.clientX - this.press.x, e.clientY - this.press.y) > MOVE_TOLERANCE) cancel();
    });
    ul.addEventListener('pointerup', cancel);
    ul.addEventListener('pointercancel', cancel);
    ul.addEventListener('scroll', cancel, { passive: true });
    // Kein Kontextmenü/Textauswahl beim langen Drücken
    ul.addEventListener('contextmenu', (e) => {
      if (this.pointerType !== 'mouse' || this.suppressClick) e.preventDefault();
    });
    // Shift+Klick soll keinen Text markieren
    ul.addEventListener('mousedown', (e) => {
      if (e.shiftKey) e.preventDefault();
    });
    ul.addEventListener('click', (e) => this.onRowClick(e));
    ul.addEventListener('dblclick', (e) => {
      const li = e.target.closest('li');
      if (!li || e.target.closest('.qty') || e.ctrlKey || e.metaKey || e.shiftKey) return;
      this.edit(li, li.dataset.name);
    });
  }

  onRowClick(e) {
    if (this.suppressClick) {
      this.suppressClick = false;
      return;
    }
    const li = e.target.closest('li');
    if (!li || e.target.closest('.qty') || this.editing) return;
    const name = li.dataset.name;
    const ctrl = e.ctrlKey || e.metaKey;
    const shift = e.shiftKey;
    const touch = (e.pointerType || this.pointerType) !== 'mouse';
    if (ctrl || shift) {
      e.preventDefault();
      this.sel.click(name, { ctrl, shift });
    } else if (this.sel.active) {
      // Maus: nur diesen auswählen (wie im Explorer); Touch: umschalten
      if (touch) this.sel.toggle(name);
      else this.sel.click(name);
    } else if (e.target.closest('.name')) {
      this.edit(li, name);
    }
  }

  // ---------- Tastatur ----------

  onKey(e) {
    if (!this.isVisible() || this.editing || e.defaultPrevented) return;
    const t = e.target;
    if (t instanceof HTMLElement && (t.closest('input, textarea, select, dialog[open]') || t.isContentEditable)) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const shift = e.shiftKey;
    const k = e.key;
    const nav = { ArrowDown: 1, ArrowUp: -1, Home: -Infinity, End: Infinity, PageDown: 10, PageUp: -10 };
    if (ctrl && k.toLowerCase() === 'a') {
      e.preventDefault();
      this.sel.selectAll();
    } else if (ctrl && k.toLowerCase() === 'c') {
      if (window.getSelection()?.toString()) return; // markierten Text normal kopieren
      e.preventDefault();
      this.copy();
    } else if (k === 'Escape') {
      if (this.sel.active) {
        e.preventDefault();
        this.sel.clear();
      }
    } else if (k === 'Delete' || (k === 'Backspace' && !ctrl)) {
      if (this.sel.active) {
        e.preventDefault();
        this.deleteSelected();
      }
    } else if (k in nav) {
      e.preventDefault();
      this.el.entries.classList.add('kbd');
      if (document.activeElement !== this.el.entries) this.el.entries.focus({ preventScroll: true });
      this.sel.move(nav[k], { ctrl, shift });
      this.rowFor(this.sel.lead)?.scrollIntoView({ block: 'nearest' });
    } else if (k === ' ' && (t === this.el.entries || t === document.body)) {
      e.preventDefault();
      this.el.entries.classList.add('kbd');
      this.sel.toggleLead();
    } else if ((k === 'F2' || (k === 'Enter' && t === this.el.entries)) && this.sel.lead) {
      e.preventDefault();
      const li = this.rowFor(this.sel.lead);
      if (li) this.edit(li, this.sel.lead);
    } else if ((k === '+' || k === '-') && !ctrl) {
      const targets = this.sel.active ? this.sel.values : this.sel.lead ? [this.sel.lead] : [];
      if (!targets.length) return;
      e.preventDefault();
      this.adjust(targets, k === '+' ? 1 : -1);
    }
  }

  // ---------- Sammelaktionen ----------

  adjust(names, delta) {
    if (names.length === 1) this.c.add(names[0], delta);
    else this.c.applyBatch(names.map((name) => ({ name, delta })), `${delta > 0 ? '+' : '−'}1 für ${names.length} Einträge`);
  }

  adjustSelected(delta) {
    if (this.sel.active) this.adjust(this.sel.values, delta);
  }

  deleteSelected() {
    const names = this.sel.values;
    if (!names.length) return;
    const cards = names.reduce((s, n) => s + this.c.get(n), 0);
    const label = names.length === 1 ? names[0] : `${names.length} Einträge`;
    this.c.remove(names, label);
    this.sel.clear();
    navigator.vibrate?.(30);
    this.toast(`${label} gelöscht (${cards} ${cards === 1 ? 'Karte' : 'Karten'})`, {
      action: {
        label: 'Rückgängig',
        run: () => {
          // nur, wenn seitdem nichts anderes geändert wurde
          const last = this.c.history[this.c.history.length - 1];
          if (last && last.name === label && (last.group ? last.group.every((g) => g.delta < 0) : last.delta < 0)) this.c.undo();
        },
      },
    });
  }

  // Export: Auswahl, falls vorhanden, sonst alles
  exportEntries() {
    const entries = this.c.entries();
    return this.sel.active ? entries.filter((e) => this.sel.has(e.name)) : entries;
  }

  exportText() {
    return toMoxfield(this.exportEntries());
  }

  // ---------- Einzelaktionen ----------

  suggest(text, datalist) {
    const m = this.getMatcher();
    datalist.innerHTML = '';
    if (!m || text.trim().length < 2) return;
    for (const name of m.search(text, 8)) {
      const o = document.createElement('option');
      o.value = name;
      datalist.appendChild(o);
    }
  }

  resolveName(text) {
    const m = this.getMatcher();
    const t = text.trim();
    if (!t) return null;
    if (!m) return t;
    const exact = m.search(t, 1)[0];
    const r = m.match(t);
    if (r?.accepted) return r.name;
    return exact && exact.toLowerCase().startsWith(t.toLowerCase()) ? exact : t;
  }

  addFromInput() {
    const name = this.resolveName(this.el.addInput.value);
    if (!name) return;
    this.c.add(name, 1);
    this.fresh = name;
    this.el.addInput.value = '';
    this.toast(`${name} hinzugefügt`);
  }

  edit(li, name) {
    if (this.editing) return;
    this.editing = true;
    const input = document.createElement('input');
    input.className = 'name-input';
    input.value = name;
    const dl = document.createElement('datalist');
    dl.id = 'dl-' + Math.random().toString(36).slice(2);
    input.setAttribute('list', dl.id);
    li.querySelector('.name').replaceWith(input, dl);
    input.focus();
    input.select();
    input.addEventListener('input', () => this.suggest(input.value, dl));
    const done = (save) => {
      if (!this.editing) return;
      this.editing = false;
      const newName = save ? this.resolveName(input.value) : null;
      if (newName && newName !== name) {
        this.c.rename(name, newName);
        this.fresh = newName;
      } else this.render();
      this.el.entries.focus({ preventScroll: true });
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') done(true);
      if (e.key === 'Escape') {
        e.preventDefault();
        done(false);
      }
    });
    input.addEventListener('blur', () => done(true));
  }

  async copy() {
    const text = this.exportText();
    if (!text) return this.toast(this.sel.active ? 'Auswahl ist leer' : 'Liste ist leer');
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    navigator.vibrate?.(30);
    const n = this.exportEntries().reduce((s, e) => s + Math.max(0, e.count), 0);
    this.toast(`${n} ${n === 1 ? 'Karte' : 'Karten'} kopiert – in Moxfield einfügen`);
  }

  async share() {
    const text = this.exportText();
    if (!text) return this.toast(this.sel.active ? 'Auswahl ist leer' : 'Liste ist leer');
    try {
      await navigator.share({ title: 'MTG-Kartenliste', text });
    } catch {
      /* abgebrochen */
    }
  }
}

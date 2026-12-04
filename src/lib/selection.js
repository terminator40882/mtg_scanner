// Mehrfachauswahl mit der üblichen Strg-/Shift-Logik (wie im Datei-Explorer).
//
// Maus/Tastatur:
//   Klick              nur diesen Eintrag auswählen
//   Strg/⌘+Klick       Eintrag zur Auswahl hinzufügen/entfernen
//   Shift+Klick        Bereich vom Anker bis hier auswählen (ersetzt die Auswahl)
//   Strg+Shift+Klick   Bereich zur Auswahl hinzufügen
//   Pfeiltasten        Fokus bewegen (ohne Taste: nur diesen auswählen,
//                      Shift: Bereich erweitern, Strg: nur Fokus bewegen)
//   Leertaste          Eintrag im Fokus umschalten
//   Strg+A             alles auswählen
// Touch (keine Tasten):
//   langes Drücken     Auswahl starten bzw. Bereich bis hier hinzufügen (= Shift)
//   Tippen             im Auswahlmodus Eintrag umschalten (= Strg)
//
// Der "Anker" ist der Ausgangspunkt für Bereiche, der "Fokus" (lead) der zuletzt
// angesprochene Eintrag. Beides sind Schlüssel, keine Indizes, damit die
// Auswahl ein Neusortieren oder Löschen von Einträgen übersteht.

export class Selection {
  constructor(keys = []) {
    this.keys = [];
    this.selected = new Set();
    this.anchor = null;
    this.lead = null;
    this.listeners = new Set();
    this.setKeys(keys);
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit() {
    for (const l of this.listeners) l(this);
  }

  // Aktuelle Einträge in Anzeigereihenfolge. Verschwundene fallen aus der Auswahl.
  setKeys(keys) {
    this.keys = [...keys];
    const present = new Set(this.keys);
    let changed = false;
    for (const k of [...this.selected]) {
      if (!present.has(k)) {
        this.selected.delete(k);
        changed = true;
      }
    }
    if (this.anchor !== null && !present.has(this.anchor)) this.anchor = null;
    if (this.lead !== null && !present.has(this.lead)) this.lead = null;
    if (changed) this.emit();
  }

  get size() {
    return this.selected.size;
  }

  get active() {
    return this.selected.size > 0;
  }

  has(key) {
    return this.selected.has(key);
  }

  // Ausgewählte Schlüssel in Anzeigereihenfolge
  get values() {
    return this.keys.filter((k) => this.selected.has(k));
  }

  range(a, b) {
    const i = this.keys.indexOf(a), j = this.keys.indexOf(b);
    if (i < 0 || j < 0) return [b];
    const [lo, hi] = i <= j ? [i, j] : [j, i];
    return this.keys.slice(lo, hi + 1);
  }

  // Klick mit Modifikatoren (ctrl = Strg oder ⌘)
  click(key, { ctrl = false, shift = false } = {}) {
    if (!this.keys.includes(key)) return;
    if (shift && this.anchor !== null) {
      const r = this.range(this.anchor, key);
      if (!ctrl) this.selected.clear();
      for (const k of r) this.selected.add(k);
      this.lead = key;
    } else if (ctrl) {
      this.toggleKey(key);
      this.anchor = this.lead = key;
    } else {
      this.selected.clear();
      this.selected.add(key);
      this.anchor = this.lead = key;
    }
    this.emit();
  }

  // Touch: Tippen im Auswahlmodus
  toggle(key) {
    this.click(key, { ctrl: true });
  }

  // Touch: langes Drücken. Ohne Auswahl: Auswahl starten. Sonst Bereich vom
  // Anker bis hier hinzufügen.
  longPress(key) {
    if (!this.active || this.anchor === null) {
      if (!this.selected.has(key)) this.toggleKey(key);
      this.anchor = this.lead = key;
      this.emit();
    } else {
      this.click(key, { ctrl: true, shift: true });
    }
  }

  toggleKey(key) {
    if (this.selected.has(key)) this.selected.delete(key);
    else this.selected.add(key);
  }

  // Tastatur: Fokus um delta verschieben (±1, ±Infinity für Anfang/Ende)
  move(delta, { ctrl = false, shift = false } = {}) {
    if (!this.keys.length) return;
    const n = this.keys.length;
    const cur = this.lead === null ? -1 : this.keys.indexOf(this.lead);
    let idx;
    if (delta === -Infinity) idx = 0;
    else if (delta === Infinity) idx = n - 1;
    else if (cur < 0) idx = delta > 0 ? 0 : n - 1; // noch kein Fokus: beim ersten/letzten beginnen
    else idx = Math.max(0, Math.min(n - 1, cur + delta));
    const key = this.keys[idx];
    if (shift) {
      if (this.anchor === null) this.anchor = this.lead ?? key;
      const r = this.range(this.anchor, key);
      if (!ctrl) this.selected.clear();
      for (const k of r) this.selected.add(k);
      this.lead = key;
    } else if (ctrl) {
      this.lead = key; // nur Fokus bewegen
    } else {
      this.selected.clear();
      this.selected.add(key);
      this.anchor = this.lead = key;
    }
    this.emit();
  }

  // Tastatur: Leertaste
  toggleLead() {
    if (this.lead === null) return this.move(1, { ctrl: true });
    this.toggleKey(this.lead);
    this.anchor = this.lead;
    this.emit();
  }

  selectAll() {
    this.selected = new Set(this.keys);
    if (this.anchor === null) this.anchor = this.keys[0] ?? null;
    this.emit();
  }

  // Alles auswählen bzw. (wenn schon alles ausgewählt) alles abwählen
  toggleAll() {
    if (this.keys.length && this.selected.size === this.keys.length) this.clear();
    else this.selectAll();
  }

  clear() {
    if (!this.selected.size && this.anchor === null) return;
    this.selected.clear();
    this.anchor = null;
    this.emit();
  }
}

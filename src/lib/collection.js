// Gezählte Karten + Moxfield-Plaintext-Export + Persistenz

export function toMoxfield(entries) {
  return entries
    .filter((e) => e.count > 0)
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name, 'en'))
    .map((e) => `${e.count} ${e.name}`)
    .join('\n');
}

export class Collection {
  constructor(storage = null, key = 'mtg-scanner.collection.v1') {
    this.storage = storage;
    this.key = key;
    this.counts = new Map(); // name -> {count, lastAdded}
    // Live-Ebene des Ausbreiten-Modus: wird laufend ersetzt und erst beim
    // Beenden des Scans fest übernommen
    this.layer = new Map(); // name -> count
    this.history = []; // für Rückgängig: [{name, delta}]
    this.listeners = new Set();
    this.load();
  }

  load() {
    if (!this.storage) return;
    try {
      const raw = this.storage.getItem(this.key);
      if (!raw) return;
      const data = JSON.parse(raw);
      for (const [name, count, lastAdded] of data.entries || []) this.counts.set(name, { count, lastAdded });
    } catch {
      /* kaputte Daten ignorieren */
    }
  }

  save() {
    if (this.storage) {
      const entries = [...this.counts.entries()].map(([n, v]) => [n, v.count, v.lastAdded]);
      this.storage.setItem(this.key, JSON.stringify({ entries }));
    }
    for (const l of this.listeners) l(this);
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  add(name, delta = 1, { record = true } = {}) {
    const cur = this.counts.get(name) || { count: 0, lastAdded: 0 };
    // Manuelle Korrekturen während eines laufenden Ausbreiten-Scans: Basis darf
    // negativ werden, solange die Summe mit der Live-Ebene ≥ 0 bleibt
    const minBase = -(this.layer.get(name) || 0);
    const count = Math.max(minBase, cur.count + delta);
    if (count === 0 && !this.layer.has(name)) this.counts.delete(name);
    else this.counts.set(name, { count, lastAdded: delta > 0 ? Date.now() : cur.lastAdded });
    if (record && count !== cur.count) this.history.push({ name, delta: count - cur.count });
    this.save();
  }

  set(name, count) {
    this.add(name, count - this.get(name));
  }

  rename(oldName, newName) {
    if (oldName === newName) return;
    const n = this.get(oldName);
    if (!n) return;
    // Live-Anteil bleibt am alten Namen hängen -> per negativer Basis ausgleichen
    const layerPart = this.layer.get(oldName) || 0;
    if (layerPart) this.counts.set(oldName, { count: -layerPart, lastAdded: 0 });
    else this.counts.delete(oldName);
    const target = this.counts.get(newName);
    this.counts.set(newName, { count: n + (target?.count || 0), lastAdded: Date.now() });
    this.history = this.history.filter((h) => h.name !== oldName);
    this.save();
  }

  undo() {
    const last = this.history.pop();
    if (!last) return null;
    this.add(last.name, -last.delta, { record: false });
    return last;
  }

  clear() {
    this.counts.clear();
    this.layer = new Map();
    this.layerAdded = {};
    this.history = [];
    this.save();
  }

  // Live-Ebene setzen (Map name -> Anzahl). Liefert neu hinzugekommene Namen.
  setLayer(map) {
    const added = [];
    for (const [n, c] of map) if (c > (this.layer.get(n) || 0)) added.push(n);
    const changed = added.length > 0 || map.size !== this.layer.size || [...map].some(([n, c]) => this.layer.get(n) !== c);
    this.layer = new Map(map);
    if (changed) {
      for (const n of added) {
        const cur = this.counts.get(n);
        if (cur) cur.lastAdded = Date.now();
        else this.layerAdded = { ...(this.layerAdded || {}), [n]: Date.now() };
      }
      this.save();
    }
    return added;
  }

  // Live-Ebene fest übernehmen
  commitLayer() {
    if (!this.layer.size) return;
    for (const [n, c] of this.layer) {
      const cur = this.counts.get(n) || { count: 0, lastAdded: Date.now() };
      this.counts.set(n, { count: cur.count + c, lastAdded: this.layerAdded?.[n] || cur.lastAdded });
      this.history.push({ name: n, delta: c });
    }
    this.layer = new Map();
    this.layerAdded = {};
    this.save();
  }

  get(name) {
    return (this.counts.get(name)?.count || 0) + (this.layer.get(name) || 0);
  }

  entries() {
    const names = new Set([...this.counts.keys(), ...this.layer.keys()]);
    return [...names].map((name) => ({
      name,
      count: this.get(name),
      lastAdded: this.counts.get(name)?.lastAdded || this.layerAdded?.[name] || 0,
    }));
  }

  get total() {
    let t = 0;
    for (const e of this.entries()) t += e.count;
    return t;
  }

  get distinct() {
    return this.entries().filter((e) => e.count > 0).length;
  }

  toMoxfield() {
    return toMoxfield(this.entries());
  }
}

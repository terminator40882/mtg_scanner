// Kartenliste: Anzahl ändern, Namen korrigieren (mit Vorschlägen), Kopieren/Teilen

export class ListView {
  constructor({ collection, getMatcher, toast }) {
    this.c = collection;
    this.getMatcher = getMatcher;
    this.toast = toast;
    this.el = {
      entries: document.getElementById('entries'),
      empty: document.getElementById('list-empty'),
      summary: document.getElementById('list-summary'),
      preview: document.getElementById('export-preview'),
      addInput: document.getElementById('add-input'),
      suggestions: document.getElementById('add-suggestions'),
    };
    this.fresh = null;
    document.getElementById('btn-copy').addEventListener('click', () => this.copy());
    document.getElementById('btn-share').addEventListener('click', () => this.share());
    document.getElementById('btn-clear').addEventListener('click', () => {
      if (this.c.total && confirm('Liste wirklich leeren?')) this.c.clear();
    });
    document.getElementById('btn-add').addEventListener('click', () => this.addFromInput());
    this.el.addInput.addEventListener('keydown', (e) => e.key === 'Enter' && this.addFromInput());
    this.el.addInput.addEventListener('input', () => this.suggest(this.el.addInput.value, this.el.suggestions));
    if (!navigator.share) document.getElementById('btn-share').classList.add('hidden');
    this.c.onChange(() => this.render());
    this.render();
  }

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

  render() {
    const entries = this.c.entries().filter((e) => e.count > 0).sort((a, b) => a.name.localeCompare(b.name, 'en'));
    const total = entries.reduce((s, e) => s + e.count, 0);
    this.el.summary.textContent = `${total} ${total === 1 ? 'Karte' : 'Karten'} · ${entries.length} verschieden`;
    this.el.empty.classList.toggle('hidden', entries.length > 0);
    this.el.preview.textContent = this.c.toMoxfield();
    if (this.editing) return; // nicht unter dem Finger neu aufbauen
    const ul = this.el.entries;
    ul.innerHTML = '';
    for (const e of entries) {
      const li = document.createElement('li');
      if (e.name === this.fresh) li.classList.add('fresh');
      li.innerHTML = `<div class="qty"><button aria-label="weniger">−</button><span></span><button aria-label="mehr">+</button></div><button class="name"></button>`;
      li.querySelector('span').textContent = e.count;
      const nameBtn = li.querySelector('.name');
      nameBtn.textContent = e.name;
      nameBtn.title = 'Antippen zum Korrigieren';
      const [minus, plus] = li.querySelectorAll('.qty button');
      minus.addEventListener('click', () => this.c.add(e.name, -1));
      plus.addEventListener('click', () => this.c.add(e.name, 1));
      nameBtn.addEventListener('click', () => this.edit(li, e.name));
      ul.appendChild(li);
    }
    this.fresh = null;
  }

  edit(li, name) {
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
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') done(true);
      if (e.key === 'Escape') done(false);
    });
    input.addEventListener('blur', () => done(true));
  }

  async copy() {
    const text = this.c.toMoxfield();
    if (!text) return this.toast('Liste ist leer');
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
    this.toast(`${this.c.total} Karten kopiert – in Moxfield einfügen`);
  }

  async share() {
    const text = this.c.toMoxfield();
    if (!text) return this.toast('Liste ist leer');
    try {
      await navigator.share({ title: 'MTG-Kartenliste', text });
    } catch {
      /* abgebrochen */
    }
  }
}

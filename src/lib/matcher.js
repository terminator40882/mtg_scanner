// Fuzzy-Abgleich von OCR-Text gegen die Kartennamen-Datenbank.
// Trigramm-Index für schnelle Kandidatensuche, gewichtete Levenshtein-Distanz
// (typische OCR-Verwechslungen kosten weniger) für die eigentliche Bewertung.

const CONFUSABLE = [
  ['l', 'i'], ['l', '1'], ['i', '1'], ['o', '0'], ['s', '5'], ['b', '8'], ['g', '9'],
  ['z', '2'], ['e', 'c'], ['a', 'o'], ['u', 'v'], ['n', 'h'], ['t', 'f'], ['c', 'o'],
  ['r', 'n'], ['j', 'i'], ['y', 'v'],
];
const CONF_SET = new Set(CONFUSABLE.flatMap(([a, b]) => [a + b, b + a]));

// Schlüsselwörter, die als eigene Regeltext-Zeile vorkommen. Ohne Positions-
// bestätigung (Titelbereich) wird so eine Zeile nie als Kartenname gewertet.
export const KEYWORD_LINES = new Set(
  [
    'flying', 'flash', 'haste', 'trample', 'vigilance', 'reach', 'defender', 'deathtouch',
    'lifelink', 'menace', 'first strike', 'double strike', 'hexproof', 'indestructible',
    'prowess', 'ward', 'shroud', 'fear', 'intimidate', 'convoke', 'delve', 'cascade',
    'changeling', 'devoid', 'storm', 'flanking', 'banding', 'wither', 'infect', 'persist',
    'undying', 'exalted', 'evolve', 'extort', 'skulk', 'fabricate', 'improvise', 'ascend',
    'riot', 'mentor', 'afterlife', 'training', 'disturb', 'decayed', 'toxic', 'enlist',
    'backup', 'bargain', 'offspring', 'gift', 'flurry', 'harmonize', 'equip', 'enchant creature',
    'landwalk', 'islandwalk', 'swampwalk', 'forestwalk', 'mountainwalk', 'plainswalk',
  ],
);

// Kurze englische Wörter, die im Regeltext vor oder nach Kartennamen stehen
const FUNCTION_WORDS = new Set(['a', 'an', 'the', 'or', 'of', 'to', 'in', 'on', 'at', 'as', 'by', 'if', 'is', 'it', 'be', 'up', 'no', 'so', 'do', 'and', 'for', 'x']);

export function normalize(s) {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[’‘`´]/g, "'")
    .replace(/æ/g, 'ae')
    // Lücken in Un-Karten ("_____ Goblin") bleiben als eigenes Zeichen erhalten,
    // sonst würde der Goblin-Token als "_____ Goblin" erkannt
    .replace(/_+/g, ' _ ')
    .replace(/[^a-z0-9'_ ]+/g, ' ')
    .replace(/'/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function trigrams(s) {
  const p = `  ${s} `;
  const out = new Set();
  for (let i = 0; i + 3 <= p.length; i++) out.add(p.slice(i, i + 3));
  return out;
}

// Gewichtete Levenshtein-Distanz
export function weightedDistance(a, b) {
  const n = a.length;
  const m = b.length;
  if (!n) return m;
  if (!m) return n;
  let prev = new Float32Array(m + 1);
  let cur = new Float32Array(m + 1);
  for (let j = 0; j <= m; j++) prev[j] = j;
  for (let i = 1; i <= n; i++) {
    cur[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= m; j++) {
      const cb = b.charCodeAt(j - 1);
      let sub = 0;
      if (ca !== cb) sub = CONF_SET.has(a[i - 1] + b[j - 1]) ? 0.4 : 1;
      // Leerzeichen werden von OCR gern verschluckt oder eingefügt
      const del = a[i - 1] === ' ' ? 0.5 : 1;
      const ins = b[j - 1] === ' ' ? 0.5 : 1;
      cur[j] = Math.min(prev[j] + del, cur[j - 1] + ins, prev[j - 1] + sub);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[m];
}

export function similarity(a, b) {
  const len = Math.max(a.length, b.length);
  if (!len) return 0;
  return 1 - weightedDistance(a, b) / len;
}

export class CardMatcher {
  // cards: [[ausgabeName, alias1, ...], ...]
  constructor(cards) {
    this.aliases = []; // {norm, output}
    this.outputs = [];
    this.index = new Map(); // trigram -> Int32 Liste
    this.byExact = new Map();
    const tmp = new Map();
    for (const entry of cards) {
      const output = entry[0];
      this.outputs.push(output);
      // Ausgabename (Split-Karten: voller Name, doppelseitige: Vorderseite)
      // und alle gedruckten Titel
      const names = new Set(entry);
      for (const alias of names) {
        const norm = normalize(alias);
        if (!norm) continue;
        const id = this.aliases.length;
        this.aliases.push({ norm, output, display: alias });
        if (!this.byExact.has(norm)) this.byExact.set(norm, id);
        for (const t of trigrams(norm)) {
          let arr = tmp.get(t);
          if (!arr) tmp.set(t, (arr = []));
          arr.push(id);
        }
      }
    }
    for (const [t, arr] of tmp) this.index.set(t, Int32Array.from(arr));
    this.counts = new Uint16Array(this.aliases.length);
  }

  candidates(norm, limit = 40) {
    const grams = trigrams(norm);
    const counts = this.counts;
    const touched = [];
    for (const t of grams) {
      const arr = this.index.get(t);
      if (!arr) continue;
      for (let k = 0; k < arr.length; k++) {
        const id = arr[k];
        if (counts[id] === 0) touched.push(id);
        counts[id]++;
      }
    }
    const scored = [];
    const qn = grams.size;
    for (const id of touched) {
      const c = counts[id];
      counts[id] = 0;
      const an = this.aliases[id].norm.length + 2;
      // Dice-Koeffizient über Trigramme
      const dice = (2 * c) / (qn + an);
      if (dice > 0.25) scored.push([dice, id]);
    }
    scored.sort((x, y) => y[0] - x[0]);
    return scored.slice(0, limit).map((s) => s[1]);
  }

  // Varianten des OCR-Textes mit Abschlag: komplett, Mehrzeichen-Verwechslungen
  // korrigiert (rn↔m, vv↔w, cl↔d), ohne erstes/letztes Wort (Müll durch
  // Manasymbole oder Rahmenteile)
  static variants(norm) {
    const out = new Map([[norm, 0]]);
    const add = (v, p) => {
      if (v.length >= 2 && !(out.get(v) <= p)) out.set(v, p);
    };
    add(norm.replace(/rn/g, 'm').replace(/vv/g, 'w').replace(/cl/g, 'd'), 0.02);
    // Nur kurze Müll-Wörter (≤ 2 Zeichen) abschneiden, und nur wenn ein
    // ausreichend langer Rest bleibt. Sonst würden Flavor-Zeilen wie
    // "master of Shiv." als Karte "Shiv" erkannt. Englische Füllwörter sind
    // kein Müll, sondern Regeltext ("a Forest", "Mountain or", "to Lightning Bolt")
    const words = norm.split(' ');
    const keep = (v) => v.replace(/ /g, '').length >= 6;
    if (words.length >= 2) {
      const last = words[words.length - 1];
      const first = words[0];
      const junk = (w) => w.length <= 2 && !FUNCTION_WORDS.has(w);
      if (junk(last)) add(words.slice(0, -1).join(' '), 0.03);
      if (junk(first)) add(words.slice(1).join(' '), 0.03);
      if (junk(last) && junk(first) && words.length >= 3) add(words.slice(1, -1).join(' '), 0.05);
    }
    return [...out.entries()].filter(([v], i) => i === 0 || keep(v));
  }

  // Liefert {name, alias, score, margin, accepted} oder null
  match(text, { minScore = 0.8 } = {}) {
    const norm = normalize(text);
    if (norm.replace(/ /g, '').length < 3) return null;
    const exact = this.byExact.get(norm);
    if (exact !== undefined) {
      const a = this.aliases[exact];
      return { name: a.output, alias: a.display, score: 1, margin: 1, accepted: true, text: norm };
    }
    const best = new Map(); // output -> [score, alias]
    for (const [v, penalty] of CardMatcher.variants(norm)) {
      for (const id of this.candidates(v)) {
        const a = this.aliases[id];
        const s = similarity(v, a.norm) - penalty;
        const prev = best.get(a.output);
        if (!prev || s > prev[0]) best.set(a.output, [s, a.display]);
      }
    }
    if (!best.size) return null;
    const ranked = [...best.entries()].sort((x, y) => y[1][0] - x[1][0]);
    const [name, [score, alias]] = ranked[0];
    const second = ranked[1] ? ranked[1][1][0] : 0;
    const margin = score - second;
    const aliasLen = normalize(alias).replace(/ /g, '').length;
    // Kurze Namen brauchen eine höhere Ähnlichkeit (z.B. "Flying" ≠ "Fling")
    const need = aliasLen <= 4 ? 0.95 : aliasLen <= 7 ? 0.88 : minScore;
    let accepted = score >= need && (margin >= 0.04 || score >= 0.97);
    // Abgeschnittener Titel: Der Text ist das Ende eines längeren Namens und
    // beginnt mitten in dessen Wort ("al Fortitude" aus "Fungal Fortitude",
    // "Icaster Mage" aus "Dualcaster Mage"; Anfang verdeckt). Passt er dazu
    // besser als zum besten Namen, nicht den kürzeren nehmen; der
    // ganze Titel kommt in einem anderen Bild.
    if (accepted)
      for (const id of this.candidates(norm)) {
        const a = this.aliases[id];
        const cut = a.norm.length - norm.length - 1;
        if (a.output === name || cut < 0 || !/[a-z0-9]/.test(a.norm[cut])) continue;
        const tail = similarity(norm, a.norm.slice(cut + 1));
        if (tail > score && tail >= 0.85) {
          accepted = false;
          break;
        }
      }
    return { name, alias, score, margin, accepted, text: norm };
  }

  // Text ist (normalisiert) genau ein Kartenname
  isExact(text) {
    return this.byExact.has(normalize(text));
  }

  // Autovervollständigung für die manuelle Korrektur
  search(query, limit = 8) {
    const norm = normalize(query);
    if (!norm) return [];
    const res = new Map();
    for (const id of this.candidates(norm, 200)) {
      const a = this.aliases[id];
      let s = similarity(norm, a.norm.slice(0, Math.max(norm.length, 1)));
      if (a.norm.startsWith(norm)) s += 1;
      const prev = res.get(a.output);
      if (prev === undefined || s > prev) res.set(a.output, s);
    }
    return [...res.entries()].sort((x, y) => y[1] - x[1]).slice(0, limit).map((e) => e[0]);
  }
}

export function isKeywordLine(text) {
  return KEYWORD_LINES.has(normalize(text));
}

// Schlüsselwort mit Kosten oder Zahl: Regeltext ("Flashback {R}", "Equip 2",
// "Crew 3", "Cycling {2}", "Ninjutsu {1}{U}"), nie ein Titel
const COST_KEYWORDS =
  'flashback|equip|crew|kicker|multikicker|cycling|\\w+cycling|ninjutsu|madness|evoke|buyback|echo|embalm|eternalize|unearth|dash|entwine|escape|foretell|morph|megamorph|disguise|transmute|overload|bestow|mutate|prototype|ward|reconfigure|channel|boast|plot|encore|scavenge|outlast|level up|suspend|replicate|retrace|surge|emerge|awaken|miracle|prowl|reinforce|fortify|recover|squad|offspring|craft|disturb|blitz|casualty|toxic|afflict|bloodthirst|fading|vanishing|amplify|modular|graft|bushido|rampage|annihilator|absorb|afterlife|fabricate|backup|bargain|spectacle|splice onto \\w+|station|tribute|renown|monstrosity|adapt|exhaust|harmonize|mobilize|sneak|warp';
const KEYWORD_COST = new RegExp(`^(${COST_KEYWORDS})( (x|\\d+|[wubrgcsxp]{1,5}|\\d+[wubrgcsxp]{1,4}))+$`);
export function isKeywordCost(text) {
  return KEYWORD_COST.test(normalize(text));
}

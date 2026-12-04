// Adaptive Last: misst die OCR-Zeit und passt Detektionsauflösung und Zahl der
// gelesenen Zeilen an, damit die App flüssig bleibt (auch wenn das Handy warm wird).

const LONG_SIDES = [736, 960, 1152, 1280, 1536];

export class PerfController {
  constructor({ targetMs = 220 } = {}) {
    this.targetMs = targetMs;
    this.level = 3; // Index in LONG_SIDES
    this.maxCandidates = 40;
    this.ewma = null;
    this.ocrTimes = [];
    this.trackTimes = [];
    this.lastAdjust = 0;
  }

  setBackend(name) {
    // CPU-Fallback: kleiner starten
    if (name === 'wasm') {
      this.level = 1;
      this.maxCandidates = 16;
      this.targetMs = 400;
    } else {
      this.level = 3;
      this.maxCandidates = 40;
      this.targetMs = 220;
    }
  }

  get longSide() {
    return LONG_SIDES[this.level];
  }

  onOcr(timings) {
    const t = timings.total;
    this.ewma = this.ewma === null ? t : this.ewma * 0.8 + t * 0.2;
    this.ocrTimes.push(performance.now());
    const now = performance.now();
    if (now - this.lastAdjust < 1500) return;
    if (this.ewma > this.targetMs * 1.35 && this.level > 0) {
      this.level--;
      this.maxCandidates = Math.max(10, Math.round(this.maxCandidates * 0.8));
      this.lastAdjust = now;
    } else if (this.ewma < this.targetMs * 0.6 && this.level < LONG_SIDES.length - 1) {
      this.level++;
      this.maxCandidates = Math.min(48, this.maxCandidates + 4);
      this.lastAdjust = now;
    }
  }

  onTrack() {
    this.trackTimes.push(performance.now());
  }

  rate(list) {
    const now = performance.now();
    while (list.length && now - list[0] > 2000) list.shift();
    return list.length / 2;
  }

  get ocrFps() {
    return this.rate(this.ocrTimes);
  }

  get trackFps() {
    return this.rate(this.trackTimes);
  }
}

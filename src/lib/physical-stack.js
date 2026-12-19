import { consistent } from './stack.js';

// ORB correspondences in guide coordinates. Look for a moving layer even
// when the background (or the next Island) wins the global homography.
export function layerStep(points) {
  const moving = [];
  for (let i = 0; i < points.length; i += 4) {
    const [x, y, dx, dy] = points.slice(i, i + 4);
    if (Math.hypot(dx, dy) >= 0.025) moving.push({ x, y, dx, dy });
  }
  let best = [];
  for (const p of moving) {
    const group = moving.filter(q => Math.hypot(p.dx - q.dx, p.dy - q.dy) < 0.04);
    if (group.length > best.length) best = group;
  }
  if (best.length < 6) return null;
  const span = key => Math.max(...best.map(p => p[key])) - Math.min(...best.map(p => p[key]));
  if (Math.max(span('x'), span('y')) < 0.18) return null;
  const mean = key => best.reduce((s, p) => s + p[key], 0) / best.length;
  return [mean('dx'), mean('dy')];
}

// A thumbnail is evidence for a physical change only, never for a name.
// Require change throughout the illustration, not just glare in one strip.
export function differentArt(a, b) {
  if (!a || !b || a.length !== 256 || b.length !== 256) return false;
  let changed = 0;
  for (let i = 0; i < 256; i += 64) {
    let aa = 0, bb = 0, ab = 0;
    for (let j = i; j < i + 64; j += 2) {
      const x = a[j] - a[j + 1], y = b[j] - b[j + 1];
      aa += x*x;
      bb += y*y;
      ab += x*y;
    }
    if (Math.min(aa, bb) > 3200 && ab < 0.45 * Math.sqrt(aa * bb)) changed++;
  }
  return changed >= 3;
}

export class PhysicalStack {
  constructor() { this.reset(); }

  reset() {
    this.current = null;
    this.art = null;
    this.interrupt();
  }

  // Pausing breaks the trajectory but does not remove a counted card.
  interrupt() {
    this.history = [];
    this.reads = [];
    this.lastRead = -Infinity;
    this.clearPull();
  }

  clearPull() {
    this.x = this.y = this.steps = 0;
    this.lastStep = -Infinity;
    this.peak = 0;
    this.transition = false;
  }

  onTrack({ ts, motion, flow = [], art }) {
    this.observe({ ts, motion, art, step: layerStep(flow) });
  }

  observe({ ts, motion, art, step }) {
    const busy = !!step || motion >= 12;
    if (step) {
      if (ts - this.lastStep > 550) this.clearPull();
      this.x += step[0];
      this.y += step[1];
      this.steps++;
      this.lastStep = ts;
      this.peak = Math.max(this.peak, Math.abs(this.x), Math.abs(this.y));
    }
    const distance = Math.max(Math.abs(this.x), Math.abs(this.y));
    // A reversal cancels the gesture, even if it briefly crossed the guide.
    if (distance < this.peak - 0.12) this.clearPull();
    if (motion >= 22 || distance >= 0.3) this.transition = true;
    if (!busy && this.transition && !differentArt(this.art, art) && !step && !this.steps)
      this.transition = false;
    const pulled = this.steps >= 2 && this.peak >= 0.72;
    const prev = this.history.at(-1);
    // Associate evidence with capture time, not OCR completion time.
    this.history.push({ ts, art, step, motion, busy, pulled, transition: this.transition,
      epoch: busy ? ts : prev?.epoch ?? -Infinity });
    if (this.history.length > 90) this.history.shift();
  }

  onFrame(t, det) {
    if (t <= this.lastRead) return null;
    this.lastRead = t;
    const frame = this.history.findLast(f => f.ts <= t);
    if (!frame || t - frame.ts > 300 || frame.busy || !det?.name || det.weak) return null;
    const { name, rect } = det;
    const changed = frame.transition && differentArt(this.art, frame.art);
    if (this.current && !frame.pulled && !(changed && name !== this.current)) {
      this.reads = [];
      return null;
    }
    const last = this.reads.at(-1);
    if (!last || last.name !== name || last.epoch !== frame.epoch || t - last.t > 2000 ||
        !consistent([last, det])) this.reads = [];
    this.reads.push({ name, rect, t, epoch: frame.epoch, uncertain: det.score < 0.95 || det.conf < 0.85 });
    if (this.reads.length < (this.reads.some(r => r.uncertain) ? 3 : 2)) return null;
    this.current = name;
    this.art = frame.art;
    this.reads = [];
    // A slow recognition result can arrive during the following pull.
    const pending = this.history.filter(f => f.ts > t);
    this.clearPull();
    this.history = [];
    for (const sample of pending) this.observe(sample);
    return name;
  }

  manualRepeat() { return this.current; }
  get status() {
    return { state: !this.current ? 'armed' : this.history.at(-1)?.pulled ? 'ready-again' : 'counted', name: this.current };
  }
}

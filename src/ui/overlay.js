// Zeichnet erkannte Karten, Instanzen und die Stapel-Hilfslinie über das Kamerabild.
// Arbeitet in Video-Pixeln und rechnet auf die angezeigte Fläche um (object-fit: cover).

export class Overlay {
  constructor(canvas, video) {
    this.canvas = canvas;
    this.video = video;
    this.ctx = canvas.getContext('2d');
    this.flash = null; // {until, name}
  }

  // Abbildung Video-Pixel -> CSS-Pixel
  mapping() {
    const cw = this.canvas.clientWidth, ch = this.canvas.clientHeight;
    const vw = this.video.videoWidth || 1, vh = this.video.videoHeight || 1;
    const s = Math.max(cw / vw, ch / vh);
    return { s, ox: (cw - vw * s) / 2, oy: (ch - vh * s) / 2, cw, ch, vw, vh };
  }

  // Sichtbarer Bereich in Video-Pixeln
  visibleRect() {
    const { s, ox, oy, cw, ch } = this.mapping();
    return { x: -ox / s, y: -oy / s, w: cw / s, h: ch / s };
  }

  // Kartenförmiger Rahmen für den Stapel-Modus (Video-Pixel)
  stackGuide() {
    const v = this.visibleRect();
    let h = v.h * 0.66;
    let w = (h * 63) / 88;
    if (w > v.w * 0.86) {
      w = v.w * 0.86;
      h = (w * 88) / 63;
    }
    return { x: v.x + (v.w - w) / 2, y: v.y + (v.h - h) / 2 - v.h * 0.03, w, h };
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(this.canvas.clientWidth * dpr), h = Math.round(this.canvas.clientHeight * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  showFlash(name, ms = 900) {
    this.flash = { until: performance.now() + ms, name };
  }

  draw(state) {
    this.resize();
    const g = this.ctx;
    const m = this.mapping();
    g.clearRect(0, 0, m.cw, m.ch);
    const P = (x, y) => [m.ox + x * m.s, m.oy + y * m.s];

    // Debug: alle Textzeilen
    if (state.debugLines) {
      g.lineWidth = 1;
      for (const r of state.debugLines) {
        // Typzeilen orange, alle anderen Zeilen blau
        g.strokeStyle = r.kind === 'type' ? 'rgba(255,160,60,.9)' : 'rgba(120,180,255,.6)';
        this.rotRect(g, r, P, m.s);
      }
    }
    // Kartenumrisse (OpenCV)
    if (state.quads?.length) {
      g.strokeStyle = 'rgba(255,255,255,.35)';
      g.lineWidth = 1.5;
      for (const q of state.quads) {
        g.beginPath();
        q.forEach(([x, y], i) => (i ? g.lineTo(...P(x, y)) : g.moveTo(...P(x, y))));
        g.closePath();
        g.stroke();
      }
    }

    if (state.mode === 'spread') {
      for (const inst of state.instances || []) {
        const [x, y] = P(inst.x, inst.y);
        const color = inst.provisional ? '#f3c44b' : inst.confirmed ? '#4fd98c' : 'rgba(255,255,255,.7)';
        const label = inst.name;
        g.font = '600 13px system-ui, sans-serif';
        const tw = g.measureText(label).width;
        g.fillStyle = 'rgba(0,0,0,.65)';
        g.fillRect(x - tw / 2 - 7, y - 11, tw + 14, 22);
        g.strokeStyle = color;
        g.lineWidth = 2;
        g.strokeRect(x - tw / 2 - 7, y - 11, tw + 14, 22);
        g.fillStyle = color;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(label, x, y + 0.5);
        if (inst.confirmed && !inst.provisional) {
          g.beginPath();
          g.arc(x - tw / 2 - 7, y - 11, 6, 0, Math.PI * 2);
          g.fill();
        }
      }
      g.strokeStyle = 'rgba(79,217,140,.9)';
      g.lineWidth = 2;
      for (const d of state.detections || []) this.rotRect(g, d.rect, P, m.s);
    } else {
      const r = this.stackGuide();
      const [x0, y0] = P(r.x, r.y);
      const w = r.w * m.s, h = r.h * m.s;
      const flashing = this.flash && performance.now() < this.flash.until;
      g.strokeStyle = flashing ? '#4fd98c' : state.stackState === 'counted' ? 'rgba(79,217,140,.7)' : 'rgba(255,255,255,.85)';
      g.lineWidth = flashing ? 5 : 3;
      g.setLineDash(state.stackState === 'armed' ? [14, 10] : []);
      this.roundRect(g, x0, y0, w, h, 16);
      g.stroke();
      g.setLineDash([]);
      // Hinweis über dem Rahmen
      g.fillStyle = 'rgba(255,255,255,.85)';
      g.font = '600 13px system-ui, sans-serif';
      g.textAlign = 'center';
      g.fillText(state.stackHint || 'Karte in den Rahmen legen', x0 + w / 2, y0 - 10);
      if (flashing) {
        g.fillStyle = 'rgba(79,217,140,.18)';
        this.roundRect(g, x0, y0, w, h, 16);
        g.fill();
      }
      g.strokeStyle = '#4fd98c';
      g.lineWidth = 2;
      for (const d of state.detections || []) this.rotRect(g, d.rect, P, m.s);
    }
  }

  rotRect(g, r, P, s) {
    const ux = Math.cos(r.angle), uy = Math.sin(r.angle);
    const pts = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) =>
      P(r.cx + (a * r.w * ux) / 2 - (b * r.h * uy) / 2, r.cy + (a * r.w * uy) / 2 + (b * r.h * ux) / 2),
    );
    g.beginPath();
    pts.forEach((p, i) => (i ? g.lineTo(...p) : g.moveTo(...p)));
    g.closePath();
    g.stroke();
  }

  roundRect(g, x, y, w, h, r) {
    g.beginPath();
    g.moveTo(x + r, y);
    g.arcTo(x + w, y, x + w, y + h, r);
    g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r);
    g.arcTo(x, y, x + w, y, r);
    g.closePath();
  }
}

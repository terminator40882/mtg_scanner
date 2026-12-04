// Kamera: Rückkamera wählen, hohe Auflösung, Fokus, Taschenlampe, Zoom, Wake Lock

// Standardkamera, solange in den Einstellungen keine gewählt ist. Auf dem Oppo
// Find X9 Ultra liefert Chrome Namen wie "camera2 0, facing back"; gewünscht
// ist "camera2 2, facing back". Ohne Treffer: Browser-Standard (Rückkamera).
export const DEFAULT_CAMERA = /\bcamera2 2\b/i;

export function pickDefaultCamera(cams) {
  return cams.find((c) => DEFAULT_CAMERA.test(c.label || '')) || null;
}

export class Camera {
  constructor(video) {
    this.video = video;
    this.stream = null;
    this.track = null;
    this.caps = {};
    this.wakeLock = null;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && this.stream) this.requestWakeLock();
    });
  }

  static async listCameras() {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const devices = await navigator.mediaDevices.enumerateDevices();
    const cams = devices.filter((d) => d.kind === 'videoinput');
    const back = cams.filter((d) => /back|rück|rear|environment|facing back/i.test(d.label));
    return (back.length ? back : cams).map((d, i) => ({ id: d.deviceId, label: d.label || `Kamera ${i + 1}` }));
  }

  async start({ deviceId = null, height = 2160 } = {}) {
    this.stop();
    const width = Math.round((height * 16) / 9);
    const video = {
      width: { ideal: width },
      height: { ideal: height },
      frameRate: { ideal: 30 },
      ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: 'environment' } }),
    };
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
    } catch (e) {
      // Gespeicherte Kamera gibt es nicht mehr (z. B. nach Löschen der Website-Daten)
      if (deviceId && (e.name === 'OverconstrainedError' || e.name === 'NotFoundError')) return this.start({ deviceId: null, height });
      if (height > 1080) return this.start({ deviceId, height: 1080 });
      throw e;
    }
    this.track = this.stream.getVideoTracks()[0];
    this.caps = this.track.getCapabilities ? this.track.getCapabilities() : {};
    const advanced = [];
    if (this.caps.focusMode?.includes('continuous')) advanced.push({ focusMode: 'continuous' });
    if (this.caps.exposureMode?.includes('continuous')) advanced.push({ exposureMode: 'continuous' });
    if (advanced.length) await this.track.applyConstraints({ advanced }).catch(() => {});
    this.video.srcObject = this.stream;
    await this.video.play();
    if (!this.video.videoWidth) await new Promise((r) => this.video.addEventListener('loadedmetadata', r, { once: true }));
    this.requestWakeLock();
    return this.info();
  }

  info() {
    const s = this.track?.getSettings?.() || {};
    return {
      width: this.video.videoWidth,
      height: this.video.videoHeight,
      deviceId: s.deviceId,
      label: this.track?.label || '',
      torch: !!this.caps.torch,
      zoom: this.caps.zoom ? { min: this.caps.zoom.min, max: this.caps.zoom.max, step: this.caps.zoom.step || 0.1, value: s.zoom ?? this.caps.zoom.min } : null,
    };
  }

  async setTorch(on) {
    if (!this.caps.torch) return false;
    await this.track.applyConstraints({ advanced: [{ torch: !!on }] });
    return true;
  }

  async setZoom(z) {
    if (!this.caps.zoom) return;
    await this.track.applyConstraints({ advanced: [{ zoom: z }] }).catch(() => {});
  }

  async requestWakeLock() {
    try {
      if ('wakeLock' in navigator && !this.wakeLock) {
        this.wakeLock = await navigator.wakeLock.request('screen');
        this.wakeLock.addEventListener('release', () => (this.wakeLock = null));
      }
    } catch {
      /* nicht unterstützt oder verweigert */
    }
  }

  stop() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.track = null;
    this.wakeLock?.release().catch(() => {});
    this.wakeLock = null;
  }
}

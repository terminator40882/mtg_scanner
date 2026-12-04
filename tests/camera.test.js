import { describe, it, expect } from 'vitest';
import { pickDefaultCamera } from '../src/camera.js';

describe('Standardkamera', () => {
  it('wählt "camera2 2, facing back"', () => {
    const cams = [
      { id: 'a', label: 'camera2 0, facing back' },
      { id: 'b', label: 'camera2 2, facing back' },
      { id: 'c', label: 'camera2 3, facing back' },
      { id: 'd', label: 'camera2 22, facing back' },
    ];
    expect(pickDefaultCamera(cams).id).toBe('b');
  });
  it('ohne passenden Namen (oder vor der Erlaubnis) keine Wahl', () => {
    expect(pickDefaultCamera([{ id: 'a', label: 'camera2 0, facing back' }, { id: 'x', label: 'camera2 22, facing back' }])).toBe(null);
    expect(pickDefaultCamera([{ id: 'a', label: '' }, { id: 'b', label: 'Kamera 2' }])).toBe(null);
    expect(pickDefaultCamera([])).toBe(null);
  });
});

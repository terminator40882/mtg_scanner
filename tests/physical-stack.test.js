import { expect, it } from 'vitest';
import { PhysicalStack, layerStep, differentArt } from '../src/lib/physical-stack.js';
import { cardPlane, selectCard, titleCrop } from '../src/lib/card-plane.js';
import { applyH } from '../src/lib/geometry.js';
import { cropRect } from '../src/lib/ocr-core.js';

const island = { name: 'Island', score: 1, conf: 0.99 };
const flow = dx => Array.from({ length: 10 }, (_, i) => [0.2, 0.1 + i * 0.08, dx, 0]).flat();
const track = (stack, ts, dx = 0) => stack.onTrack({ ts, motion: dx ? 28 : 0, flow: flow(dx) });

it('replays motion received ahead of OCR and ignores old frames', () => {
  const s = new PhysicalStack();
  track(s, 0);
  expect(s.onFrame(0, island)).toBeNull();
  track(s, 100);
  track(s, 200, 0.4);
  track(s, 300, 0.4);
  expect(s.onFrame(100, island)).toBe('Island');
  expect(s.onFrame(100, island)).toBeNull();
  expect(s.onFrame(300, island)).toBeNull();
  track(s, 400);
  expect(s.onFrame(400, island)).toBeNull();
  track(s, 500);
  expect(s.onFrame(500, island)).toBe('Island');
  expect(s.status.state).toBe('counted');
});

it('cancels a reversed pull, even after crossing the threshold', () => {
  const s = new PhysicalStack();
  for (const [i, dx] of [0,0,.4,.4,-.4,-.4,0,0,0].entries()) {
    track(s, i*100, dx);
    expect(s.onFrame(i*100, island)).toBe(i === 1 ? 'Island' : null);
  }
});

it('does not pool conflicting names or votes from opposite sides of a transition', () => {
  const s = new PhysicalStack();
  for (const [i, name] of ['Island','Forest','Island',null,'Island','Island'].entries()) {
    track(s, i*100, name ? 0 : .35);
    expect(s.onFrame(i*100, { name })).toBe(i === 5 ? 'Island' : null);
  }
});

it('rejects local motion and a single band of glare', () => {
  expect(layerStep(Array(12).fill([.1,.1,.3,0]).flat())).toBeNull();
  const a = Uint8Array.from({ length: 256 }, (_, i) => 255*(i%2));
  expect(differentArt(a, a.slice().fill(255, 0, 64))).toBe(false);
  expect(differentArt(a, a.map(x => 255-x))).toBe(true);
});

it('maps the card plane to the four observed corners and samples a title', () => {
  const guide = { x: 0, y: 0, w: 630, h: 880 };
  const corners = [[20,5],[610,15],[630,870],[0,880]];
  expect(selectCard([corners.slice().reverse()], guide)).toEqual(corners);
  expect(selectCard([corners], { ...guide, w: 180 })).toBeNull();
  const H = cardPlane(corners);
  [[0,0],[1,0],[1,1],[0,1]].forEach(([x,y], i) => {
    applyH(H,x,y).forEach((v,j) => expect(v).toBeCloseTo(corners[i][j]));
  });
  const box = { cx: 170, cy: 68, w: 120, h: 26, angle: 0.015 };
  const local = { ...box, cx: 70, cy: 20 };
  const plane = titleCrop(corners, box, { local });
  const img = { width: 140, height: 40, data: new Uint8Array(140*40*4).fill(255) };
  const crop = cropRect(img, plane.rect, { plane });
  expect(crop.width).toBeGreaterThan(200);
  expect(crop.data.every(v => v === 1)).toBe(true);
  expect(titleCrop(corners, {...box, cy: 500}, {local})).toBeNull();
});

it('drops partial evidence across pauses without rearming a counted card', () => {
  const s = new PhysicalStack();
  track(s, 0);
  s.onFrame(0, island);
  s.interrupt();
  track(s, 100);
  expect(s.onFrame(100, island)).toBeNull();
  track(s, 200);
  expect(s.onFrame(200, island)).toBe('Island');
  track(s, 300, .5);
  s.interrupt();
  track(s, 400, .4);
  for (const t of [500,600,700]) {
    track(s, t);
    expect(s.onFrame(t, island)).toBeNull();
  }
});

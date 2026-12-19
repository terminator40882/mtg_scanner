import { applyH, matInv } from './geometry.js';

// Upright card nearest the stack guide. Reject artwork and partial contours.
export function selectCard(quads, guide) {
  const target = [[0,0],[1,0],[1,1],[0,1]];
  for (const q of quads) {
    const corners = target.map(([u, v]) => q.find(([x, y]) =>
      Math.abs((x - guide.x) / guide.w - u) < 0.21 &&
      Math.abs((y - guide.y) / guide.h - v) < 0.21));
    if (corners.every(Boolean)) return corners;
  }
  return null;
}

// Unit square -> observed card. Re-use the original text detector's
// centre and dimensions so mana symbols stay outside the recognition crop.
export function cardPlane([[x,y],[a,b],[c,d],[e,f]]) {
  const dx = a-c, dy = b-d, ex = e-c, ey = f-d;
  const sx = x-a+c-e, sy = y-b+d-f;
  const det = dx*ey - dy*ex;
  if (Math.abs(det) < 1e-6) return null;
  const g = (sx*ey - sy*ex)/det, h = (dx*sy - dy*sx)/det;
  return [a-x+g*a, e-x+h*e, x, b-y+g*b, f-y+h*f, y, g, h, 1];
}

export function titleCrop(quad, box, region) {
  const H = cardPlane(quad);
  const inverse = H && matInv(H);
  if (!inverse) return null;
  const { cx, cy, angle, w, h } = box;
  const [u,v] = applyH(inverse, cx, cy);
  if (!(u > 0 && u < 1 && v > 0 && v < 0.2)) return null;
  const offset = (l, angle) => applyH(inverse, cx + Math.cos(angle)*l, cy + Math.sin(angle)*l);
  const [left, y0] = offset(-w/2, angle), [right, y1] = offset(w/2, angle);
  const top = offset(-h/2, angle + Math.PI/2)[1], bottom = offset(h/2, angle + Math.PI/2)[1];
  if (!(right > left && bottom > top && Math.abs(y1-y0) < (bottom-top)*0.45)) return null;
  const scale = region.local.w / w;
  return {
    rect: { cx: u, cy: v, angle: 0, w: right-left, h: bottom-top },
    ratio: (right-left)*63/((bottom-top)*88),
    project(x, y) {
      const [px,py] = applyH(H,x,y);
      return [region.local.cx + (px-cx)*scale, region.local.cy + (py-cy)*scale];
    },
  };
}

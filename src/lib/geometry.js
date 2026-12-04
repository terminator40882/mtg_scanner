// Geometrie-Hilfen: konvexe Hülle, minimales Rechteck, Homographien, Ähnlichkeitstransformation

export function convexHull(points) {
  // points: [[x,y],...] -> Hülle gegen den Uhrzeigersinn (Andrew's Monotone Chain)
  const p = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

// Minimales umschließendes Rechteck (rotating calipers über die Hüllenkanten).
// Rückgabe: {cx, cy, w, h, angle} mit w = Ausdehnung entlang ux=(cos,sin), h senkrecht dazu
export function minAreaRect(points) {
  const hull = convexHull(points);
  if (hull.length === 1) return { cx: hull[0][0], cy: hull[0][1], w: 0, h: 0, angle: 0 };
  let best = null;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-9) continue;
    const ux = (b[0] - a[0]) / len;
    const uy = (b[1] - a[1]) / len;
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (const q of hull) {
      const u = q[0] * ux + q[1] * uy;
      const v = -q[0] * uy + q[1] * ux;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const area = (maxU - minU) * (maxV - minV);
    if (!best || area < best.area) {
      const cu = (minU + maxU) / 2;
      const cv = (minV + maxV) / 2;
      best = { area, cx: cu * ux - cv * uy, cy: cu * uy + cv * ux, w: maxU - minU, h: maxV - minV, angle: Math.atan2(uy, ux) };
    }
  }
  // Normalisieren: w ist die längere Seite, Winkel in (-90°, 90°]
  let { cx, cy, w, h, angle } = best;
  if (h > w) {
    [w, h] = [h, w];
    angle += Math.PI / 2;
  }
  while (angle > Math.PI / 2) angle -= Math.PI;
  while (angle <= -Math.PI / 2) angle += Math.PI;
  return { cx, cy, w, h, angle };
}

// Ecken eines gedrehten Rechtecks: oben-links, oben-rechts, unten-rechts, unten-links (Leserichtung)
export function rectCorners({ cx, cy, w, h, angle }) {
  const ux = Math.cos(angle), uy = Math.sin(angle);
  const vx = -uy, vy = ux;
  const hw = w / 2, hh = h / 2;
  return [
    [cx - ux * hw - vx * hh, cy - uy * hw - vy * hh],
    [cx + ux * hw - vx * hh, cy + uy * hw - vy * hh],
    [cx + ux * hw + vx * hh, cy + uy * hw + vy * hh],
    [cx - ux * hw + vx * hh, cy - uy * hw + vy * hh],
  ];
}

// 3x3-Matrizen als Array der Länge 9 (zeilenweise)
export const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function matMul(a, b) {
  const r = new Array(9);
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++) r[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
  return r;
}

export function matInv(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) return null;
  const inv = [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d];
  return inv.map((v) => v / det);
}

export function applyH(m, x, y) {
  const w = m[6] * x + m[7] * y + m[8];
  return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w];
}

export function scaleMat(s) {
  return [s, 0, 0, 0, s, 0, 0, 0, 1];
}

// Lokaler Maßstab einer Homographie an Punkt (x,y) (Wurzel der Jacobi-Determinante)
export function localScale(m, x, y) {
  const [x0, y0] = applyH(m, x, y);
  const [x1, y1] = applyH(m, x + 1, y);
  const [x2, y2] = applyH(m, x, y + 1);
  return Math.sqrt(Math.abs((x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0)));
}

// Ähnlichkeitstransformation (Skalierung+Rotation+Verschiebung) aus Punktpaaren
// src[i] -> dst[i], kleinste Quadrate (Umeyama ohne Spiegelung). Rückgabe als 3x3.
export function fitSimilarity(src, dst) {
  const n = src.length;
  if (n < 2) {
    if (n === 1) return [1, 0, dst[0][0] - src[0][0], 0, 1, dst[0][1] - src[0][1], 0, 0, 1];
    return null;
  }
  let sx = 0, sy = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) {
    sx += src[i][0]; sy += src[i][1]; dx += dst[i][0]; dy += dst[i][1];
  }
  sx /= n; sy /= n; dx /= n; dy /= n;
  let a = 0, b = 0, ss = 0;
  for (let i = 0; i < n; i++) {
    const px = src[i][0] - sx, py = src[i][1] - sy;
    const qx = dst[i][0] - dx, qy = dst[i][1] - dy;
    a += px * qx + py * qy;
    b += px * qy - py * qx;
    ss += px * px + py * py;
  }
  if (ss < 1e-9) return null;
  const c = a / ss, s = b / ss;
  return [c, -s, dx - (c * sx - s * sy), s, c, dy - (s * sx + c * sy), 0, 0, 1];
}

// RANSAC über Punktpaare für eine Ähnlichkeitstransformation
export function ransacSimilarity(src, dst, { threshold, iterations = 60, rng = Math.random } = {}) {
  const n = src.length;
  if (n < 2) return null;
  let best = null;
  let bestInliers = [];
  const pairs = n <= 12 ? allPairs(n) : null;
  const iters = pairs ? pairs.length : iterations;
  for (let k = 0; k < iters; k++) {
    let i, j;
    if (pairs) [i, j] = pairs[k];
    else {
      i = Math.floor(rng() * n);
      j = Math.floor(rng() * (n - 1));
      if (j >= i) j++;
    }
    const m = fitSimilarity([src[i], src[j]], [dst[i], dst[j]]);
    if (!m) continue;
    const inl = [];
    for (let t = 0; t < n; t++) {
      const [x, y] = applyH(m, src[t][0], src[t][1]);
      if (Math.hypot(x - dst[t][0], y - dst[t][1]) < threshold) inl.push(t);
    }
    if (inl.length > bestInliers.length) {
      bestInliers = inl;
      best = m;
    }
  }
  if (bestInliers.length < 2) return null;
  const refined = fitSimilarity(bestInliers.map((t) => src[t]), bestInliers.map((t) => dst[t]));
  return { matrix: refined || best, inliers: bestInliers };
}

function allPairs(n) {
  const out = [];
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) out.push([i, j]);
  return out;
}

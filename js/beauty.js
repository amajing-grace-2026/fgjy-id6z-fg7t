// Amajing Cantik — mesin efek kecantikan (murni JS, tanpa ctx.filter agar jalan juga di Safari lama).
// Semua efek dihitung hanya di kotak sekitar wajah, lalu ditempel kembali ke gambar.

// Indeks titik wajah MediaPipe Face Mesh (478 titik)
export const IDX = {
  oval: [10,338,297,332,284,251,389,356,454,323,361,288,397,365,379,378,400,377,152,148,176,149,150,136,172,58,132,93,234,127,162,21,54,103,67,109],
  eyeR: [33,7,163,144,145,153,154,155,133,173,157,158,159,160,161,246],
  eyeL: [263,249,390,373,374,380,381,382,362,398,384,385,386,387,388,466],
  browR: [70,63,105,66,107,55,65,52,53,46],
  browL: [300,293,334,296,336,285,295,282,283,276],
  lipsOut: [61,146,91,181,84,17,314,405,321,375,291,409,270,269,267,0,37,39,40,185],
  lipsIn: [78,95,88,178,87,14,317,402,318,324,308,415,310,311,312,13,82,81,80,191],
  nostrils: [98,97,2,326,327,294,278,344,440,275,4,45,220,115,48,64],
  jawR: [132,172,150],
  jawL: [361,397,379],
  irisR: 468, irisL: 473, nose: 1, chin: 152, cheekR: 205, cheekL: 425,
};

export const PRESET = {
  natural: { smooth: 45, bright: 25, eyes: 20, lips: 20, blush: 15, teeth: 20, bigEye: 10, slim: 15, arm: 15, body: 15 },
  sedang:  { smooth: 65, bright: 40, eyes: 35, lips: 35, blush: 25, teeth: 35, bigEye: 20, slim: 30, arm: 30, body: 25 },
  glam:    { smooth: 85, bright: 55, eyes: 50, lips: 55, blush: 40, teeth: 50, bigEye: 35, slim: 45, arm: 45, body: 40 },
};

export const LIP_COLORS = {
  rose: [214, 72, 102], nude: [196, 110, 100], merah: [200, 30, 50], coral: [240, 104, 84], plum: [150, 50, 90],
};

const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);

// Box blur terpisah (3 lintasan ≈ gaussian) untuk buffer 1 kanal Float32
function boxBlur1(src, w, h, r, passes = 3) {
  if (r < 1) return src.slice();
  let a = src.slice(), b = new Float32Array(src.length);
  const iarr = 1 / (r + r + 1);
  for (let p = 0; p < passes; p++) {
    // horizontal a -> b
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let acc = a[row] * (r + 1);
      for (let i = 1; i <= r; i++) acc += a[row + Math.min(i, w - 1)];
      for (let x = 0; x < w; x++) {
        b[row + x] = acc * iarr;
        acc += a[row + Math.min(x + r + 1, w - 1)] - a[row + Math.max(x - r, 0)];
      }
    }
    // vertical b -> a
    for (let x = 0; x < w; x++) {
      let acc = b[x] * (r + 1);
      for (let i = 1; i <= r; i++) acc += b[Math.min(i, h - 1) * w + x];
      for (let y = 0; y < h; y++) {
        a[y * w + x] = acc * iarr;
        acc += b[Math.min(y + r + 1, h - 1) * w + x] - b[Math.max(y - r, 0) * w + x];
      }
    }
  }
  return a;
}

// Gambar poligon (titik dalam piksel region) jadi mask Float32 0..1
function polyMask(w, h, polys, subtract = []) {
  const c = new OffscreenCanvasOr(w, h);
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  for (const p of polys) { path(g, p); g.fill(); }
  g.globalCompositeOperation = 'destination-out';
  for (const p of subtract) { path(g, p); g.fill(); }
  const d = g.getImageData(0, 0, w, h).data;
  const m = new Float32Array(w * h);
  for (let i = 0; i < m.length; i++) m[i] = d[i * 4 + 3] / 255;
  return m;
}
function path(g, pts) {
  g.beginPath();
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
  g.closePath();
}
function OffscreenCanvasOr(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
}

// Perbesar poligon dari titik tengahnya (k=1.2 → 20% lebih besar)
function grow(pts, k) {
  let cx = 0, cy = 0;
  for (const p of pts) { cx += p[0]; cy += p[1]; }
  cx /= pts.length; cy /= pts.length;
  return pts.map(([x, y]) => [cx + (x - cx) * k, cy + (y - cy) * k]);
}

// Kotak wajah (piksel gambar penuh) dari landmark ter-normalisasi
export function faceBox(lm, W, H, pad = 0.4) {
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (const p of lm) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
  x0 *= W; x1 *= W; y0 *= H; y1 *= H;
  const fw = x1 - x0, fh = y1 - y0;
  const bx = Math.max(0, Math.floor(x0 - fw * pad)), by = Math.max(0, Math.floor(y0 - fh * pad));
  const ex = Math.min(W, Math.ceil(x1 + fw * pad)), ey = Math.min(H, Math.ceil(y1 + fh * pad));
  return { x: bx, y: by, w: ex - bx, h: ey - by, fw, fh };
}

/**
 * Terapkan semua efek ke satu wajah.
 * img: ImageData gambar penuh (diubah langsung). lm: 478 landmark {x,y} normalisasi.
 * s: pengaturan 0..100. lipColor: [r,g,b]
 */
export function beautifyFace(img, lm, s, lipColor) {
  const W = img.width, H = img.height;
  const box = faceBox(lm, W, H);
  const { x: bx, y: by, w, h, fw } = box;
  if (w < 8 || h < 8) return;
  const P = (i) => [lm[i].x * W - bx, lm[i].y * H - by];
  const poly = (arr) => arr.map(P);
  const n = w * h;

  // Salin region ke Float32 per kanal
  const R = new Float32Array(n), G = new Float32Array(n), B = new Float32Array(n);
  const D = img.data;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const j = ((by + y) * W + bx + x) * 4, i = y * w + x;
    R[i] = D[j]; G[i] = D[j + 1]; B[i] = D[j + 2];
  }

  const feather = Math.max(2, Math.round(fw / 45));

  // ---------- mask kulit ----------
  const oval = poly(IDX.oval);
  const eyeR = grow(poly(IDX.eyeR), 1.45), eyeL = grow(poly(IDX.eyeL), 1.45);
  const browR = grow(poly(IDX.browR), 1.25), browL = grow(poly(IDX.browL), 1.25);
  const lipsO = grow(poly(IDX.lipsOut), 1.12);
  const nostr = grow(poly(IDX.nostrils), 0.9);
  let skin = polyMask(w, h, [grow(oval, 0.98)], [eyeR, eyeL, browR, browL, lipsO, nostr]);
  skin = boxBlur1(skin, w, h, feather);
  // Bobot warna kulit (YCbCr lunak) supaya rambut/kacamata/latar tidak ikut diproses
  for (let i = 0; i < n; i++) {
    if (skin[i] < 0.01) continue;
    const r = R[i], g = G[i], b = B[i];
    const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
    const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
    const dcb = Math.max(0, Math.abs(cb - 108) - 22), dcr = Math.max(0, Math.abs(cr - 152) - 24);
    const tone = Math.exp(-(dcb * dcb + dcr * dcr) / 120);
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const dark = lum < 35 ? lum / 35 : 1; // rambut gelap
    skin[i] *= 0.35 + 0.65 * tone * dark;
  }
  skin = boxBlur1(skin, w, h, Math.max(1, feather >> 1), 1);

  // ---------- 1. haluskan kulit (surface blur + kembalikan tekstur halus) ----------
  if (s.smooth > 0) {
    const k = s.smooth / 100;
    const rad = Math.max(2, Math.round(fw / 55 * (0.6 + k)));
    const sigma = 10 + 26 * k;
    const bR = boxBlur1(R, w, h, rad), bG = boxBlur1(G, w, h, rad), bB = boxBlur1(B, w, h, rad);
    const fR = boxBlur1(R, w, h, 1, 1), fG = boxBlur1(G, w, h, 1, 1), fB = boxBlur1(B, w, h, 1, 1);
    const keepTex = 0.35 - 0.2 * k;
    for (let i = 0; i < n; i++) {
      const m = skin[i] * k;
      if (m < 0.005) continue;
      const d = (Math.abs(R[i] - bR[i]) + Math.abs(G[i] - bG[i]) + Math.abs(B[i] - bB[i])) / 3;
      const wgt = Math.exp(-(d * d) / (2 * sigma * sigma)) * m;
      const tr = (R[i] - fR[i]) * keepTex, tg = (G[i] - fG[i]) * keepTex, tb = (B[i] - fB[i]) * keepTex;
      R[i] += (bR[i] + tr - R[i]) * wgt;
      G[i] += (bG[i] + tg - G[i]) * wgt;
      B[i] += (bB[i] + tb - B[i]) * wgt;
    }
  }

  // ---------- 2. cerahkan kulit + rona hangat ----------
  if (s.bright > 0) {
    const k = s.bright / 100;
    for (let i = 0; i < n; i++) {
      const m = skin[i] * k;
      if (m < 0.005) continue;
      // naikkan luminans dengan kurva lembut, warna kulit (chroma) tetap terjaga
      const r = R[i], g = G[i], b = B[i];
      const L = 0.299 * r + 0.587 * g + 0.114 * b + 1;
      const L2 = L + (255 - L) * 0.22 * m * (1 - L / 400);
      const q = L2 / L;
      R[i] = r * q + 3 * m; G[i] = g * q + 1 * m; B[i] = b * q;
    }
  }

  // ---------- 3. blush pipi ----------
  if (s.blush > 0) {
    const k = s.blush / 100 * 0.5;
    const rad = fw * 0.13;
    for (const ci of [IDX.cheekR, IDX.cheekL]) {
      const [cx, cy] = P(ci);
      const x0 = Math.max(0, Math.floor(cx - rad)), x1 = Math.min(w - 1, Math.ceil(cx + rad));
      const y0 = Math.max(0, Math.floor(cy - rad * 0.8)), y1 = Math.min(h - 1, Math.ceil(cy + rad * 0.8));
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const dx = (x - cx) / rad, dy = (y - cy) / (rad * 0.8);
        const d2 = dx * dx + dy * dy;
        if (d2 >= 1) continue;
        const i = y * w + x;
        const a = (1 - d2) * (1 - d2) * k * Math.min(1, skin[i] * 1.6);
        R[i] += (softLight(R[i], 235) - R[i]) * a;
        G[i] += (softLight(G[i], 120) - G[i]) * a;
        B[i] += (softLight(B[i], 140) - B[i]) * a;
      }
    }
  }

  // ---------- 4. bibir + gigi ----------
  if (s.lips > 0 || s.teeth > 0) {
    const inner = poly(IDX.lipsIn);
    if (s.lips > 0) {
      let lip = polyMask(w, h, [poly(IDX.lipsOut)], [inner]);
      lip = boxBlur1(lip, w, h, Math.max(1, feather >> 1));
      const k = s.lips / 100 * 0.75, [lr, lg, lb] = lipColor;
      for (let i = 0; i < n; i++) {
        const a = lip[i] * k;
        if (a < 0.005) continue;
        R[i] += (overlay(R[i], lr) - R[i]) * a;
        G[i] += (overlay(G[i], lg) - G[i]) * a;
        B[i] += (overlay(B[i], lb) - B[i]) * a;
      }
    }
    if (s.teeth > 0) {
      let tm = polyMask(w, h, [grow(inner, 0.95)]);
      tm = boxBlur1(tm, w, h, 1, 2);
      const k = s.teeth / 100;
      for (let i = 0; i < n; i++) {
        if (tm[i] < 0.01) continue;
        const r = R[i], g = G[i], b = B[i];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        if (lum < 70) continue; // rongga mulut gelap, bukan gigi
        const a = tm[i] * k * Math.min(1, (lum - 70) / 50);
        // kurangi kuning, sedikit cerahkan
        const tgt = Math.min(255, lum * 1.08 + 6);
        R[i] += (tgt - r) * a * 0.8; G[i] += (tgt - g) * a * 0.8; B[i] += (tgt + 4 - b) * a;
      }
    }
  }

  // ---------- 5. mata lebih cerah & tajam ----------
  if (s.eyes > 0) {
    let em = polyMask(w, h, [grow(poly(IDX.eyeR), 1.15), grow(poly(IDX.eyeL), 1.15)]);
    em = boxBlur1(em, w, h, Math.max(1, feather >> 2), 2);
    const k = s.eyes / 100;
    const bR = boxBlur1(R, w, h, 2, 1), bG = boxBlur1(G, w, h, 2, 1), bB = boxBlur1(B, w, h, 2, 1);
    for (let i = 0; i < n; i++) {
      const a = em[i] * k;
      if (a < 0.005) continue;
      // unsharp mask + kontras + terang
      R[i] = R[i] + (R[i] - bR[i]) * 1.2 * a; G[i] = G[i] + (G[i] - bG[i]) * 1.2 * a; B[i] = B[i] + (B[i] - bB[i]) * 1.2 * a;
      const c = 1 + 0.25 * a, br = 10 * a;
      R[i] = (R[i] - 128) * c + 128 + br; G[i] = (G[i] - 128) * c + 128 + br; B[i] = (B[i] - 128) * c + 128 + br;
    }
  }

  // ---------- 6. geometri: mata besar + wajah tirus (warp mundur) ----------
  const warps = [];
  if (s.bigEye > 0) {
    const eyeW = dist(P(33), P(133));
    for (const ic of [IDX.irisR, IDX.irisL]) {
      const c = lm.length > ic ? P(ic) : centroid(poly(ic === IDX.irisR ? IDX.eyeR : IDX.eyeL));
      warps.push({ t: 'bulge', c, r: eyeW * 1.15, s: s.bigEye / 100 * 0.28 });
    }
  }
  if (s.slim > 0) {
    const nose = P(IDX.nose), chin = P(IDX.chin);
    const tgt = [(nose[0] * 2 + chin[0]) / 3, (nose[1] * 2 + chin[1]) / 3];
    const amt = s.slim / 100 * fw * 0.035;
    for (const j of [...IDX.jawR, ...IDX.jawL]) {
      const c = P(j);
      const vx = tgt[0] - c[0], vy = tgt[1] - c[1], L = Math.hypot(vx, vy) || 1;
      warps.push({ t: 'move', c, v: [vx / L * amt, vy / L * amt], r: fw * 0.38 });
    }
  }

  let oR = R, oG = G, oB = B;
  if (warps.length) {
    oR = new Float32Array(n); oG = new Float32Array(n); oB = new Float32Array(n);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let sx = x, sy = y;
      for (let q = warps.length - 1; q >= 0; q--) {
        const wp = warps[q];
        const dx = sx - wp.c[0], dy = sy - wp.c[1];
        const d2 = dx * dx + dy * dy, r2 = wp.r * wp.r;
        if (d2 >= r2) continue;
        if (wp.t === 'bulge') {
          const f = 1 - wp.s * (1 - d2 / r2) * (1 - d2 / r2);
          sx = wp.c[0] + dx * f; sy = wp.c[1] + dy * f;
        } else {
          // falloff halus (tanpa tepi patah)
          const t = 1 - d2 / r2, f = t * t;
          sx -= wp.v[0] * f; sy -= wp.v[1] * f;
        }
      }
      const i = y * w + x;
      sample(R, G, B, w, h, sx, sy, oR, oG, oB, i);
    }
  }

  // Tulis kembali (bingkai luar region tidak berubah karena warp & mask hilang di tepi)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const j = ((by + y) * W + bx + x) * 4, i = y * w + x;
    D[j] = clamp(oR[i]); D[j + 1] = clamp(oG[i]); D[j + 2] = clamp(oB[i]);
  }
}

function sample(R, G, B, w, h, x, y, oR, oG, oB, i) {
  if (x < 0) x = 0; if (y < 0) y = 0;
  if (x > w - 1.001) x = w - 1.001; if (y > h - 1.001) y = h - 1.001;
  const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0;
  const a = y0 * w + x0, b = a + 1, c = a + w, d = c + 1;
  const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
  oR[i] = R[a] * w00 + R[b] * w10 + R[c] * w01 + R[d] * w11;
  oG[i] = G[a] * w00 + G[b] * w10 + G[c] * w01 + G[d] * w11;
  oB[i] = B[a] * w00 + B[b] * w10 + B[c] * w01 + B[d] * w11;
}

function overlay(a, b) { return a < 128 ? (2 * a * b) / 255 : 255 - (2 * (255 - a) * (255 - b)) / 255; }
function softLight(a, b) {
  const A = a / 255, Bv = b / 255;
  const r = Bv < 0.5 ? A - (1 - 2 * Bv) * A * (1 - A) : A + (2 * Bv - 1) * ((A <= 0.25 ? ((16 * A - 12) * A + 4) * A : Math.sqrt(A)) - A);
  return r * 255;
}
function dist(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); }
function centroid(p) { let x = 0, y = 0; for (const q of p) { x += q[0]; y += q[1]; } return [x / p.length, y / p.length]; }

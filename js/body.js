// Amajing Cantik — rampingkan lengan & tubuh dari titik pose MediaPipe (33 titik).
// Cara kerja: tiap tulang (bahu→siku, siku→pergelangan, badan) jadi "sumbu". Piksel di dekat sumbu
// mengambil warna dari posisi yang sedikit lebih jauh dari sumbu → bagian tubuh tampak lebih sempit.

const PL = { nose: 0, shL: 11, shR: 12, elL: 13, elR: 14, wrL: 15, wrR: 16, hipL: 23, hipR: 24 };
const sstep = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

function segments(lm, W, H, s) {
  const P = (i) => [lm[i].x * W, lm[i].y * H];
  const vis = (i) => (lm[i].visibility ?? 1) > 0.5;
  const segs = [];
  if (!vis(PL.shL) || !vis(PL.shR)) return segs;
  const shL = P(PL.shL), shR = P(PL.shR);
  const sw = Math.hypot(shL[0] - shR[0], shL[1] - shR[1]);
  if (sw < 12) return segs;

  // lengan
  if (s.arm > 0) {
    const k = s.arm / 100 * 0.45;
    const armW = (t) => sstep(-0.2, 0.15, t) * sstep(1.15, 0.85, t);
    for (const [sh, el, wr] of [[PL.shL, PL.elL, PL.wrL], [PL.shR, PL.elR, PL.wrR]]) {
      if (vis(sh) && vis(el)) segs.push({ a: P(sh), b: P(el), R: sw * 0.30, k, w: armW });
      if (vis(el) && vis(wr)) segs.push({ a: P(el), b: P(wr), R: sw * 0.22, k: k * 0.7, w: armW });
    }
  }
  // badan: dari bawah leher sampai sedikit di bawah pinggul, paling kuat di pinggang
  if (s.body > 0 && vis(PL.hipL) && vis(PL.hipR)) {
    const hL = P(PL.hipL), hR = P(PL.hipR);
    const ms = [(shL[0] + shR[0]) / 2, (shL[1] + shR[1]) / 2];
    const mh = [(hL[0] + hR[0]) / 2, (hL[1] + hR[1]) / 2];
    const v = [mh[0] - ms[0], mh[1] - ms[1]];
    const a = [ms[0] + v[0] * 0.08, ms[1] + v[1] * 0.08];
    const b = [mh[0] + v[0] * 0.35, mh[1] + v[1] * 0.35];
    const hw = Math.hypot(hL[0] - hR[0], hL[1] - hR[1]);
    const R = Math.max(sw * 0.95, hw * 1.6);
    const k = s.body / 100 * 0.28;
    // t: 0 = bawah leher, ~0.74 = garis pinggul, 1 = paha atas
    const w = (t) => sstep(-0.12, 0.08, t) * sstep(1.12, 0.88, t) * (0.3 + 0.7 * Math.exp(-(((t - 0.55) / 0.28) ** 2)));
    segs.push({ a, b, R, k, w });
  }
  return segs;
}

/** img: ImageData (diubah langsung). poses: array landmark pose ter-normalisasi. s: {arm, body} 0..100 */
export function slimBodies(img, poses, s) {
  const W = img.width, H = img.height;
  const segs = poses.flatMap((lm) => segments(lm, W, H, s));
  if (!segs.length) return;

  // siapkan geometri tiap segmen + kotak pengaruhnya
  let X0 = W, Y0 = H, X1 = 0, Y1 = 0;
  for (const g of segs) {
    const dx = g.b[0] - g.a[0], dy = g.b[1] - g.a[1];
    g.len = Math.hypot(dx, dy) || 1;
    g.ux = dx / g.len; g.uy = dy / g.len;     // arah sepanjang tulang
    g.nx = -g.uy; g.ny = g.ux;                 // tegak lurus
    const ext = g.len * 0.2 + g.R;
    g.x0 = Math.max(0, Math.floor(Math.min(g.a[0], g.b[0]) - ext)); g.x1 = Math.min(W - 1, Math.ceil(Math.max(g.a[0], g.b[0]) + ext));
    g.y0 = Math.max(0, Math.floor(Math.min(g.a[1], g.b[1]) - ext)); g.y1 = Math.min(H - 1, Math.ceil(Math.max(g.a[1], g.b[1]) + ext));
    X0 = Math.min(X0, g.x0); Y0 = Math.min(Y0, g.y0); X1 = Math.max(X1, g.x1); Y1 = Math.max(Y1, g.y1);
  }

  const src = new Uint8ClampedArray(img.data); // salinan asli untuk diambil sampelnya
  const D = img.data;
  for (let y = Y0; y <= Y1; y++) {
    for (let x = X0; x <= X1; x++) {
      let ox = 0, oy = 0;
      for (let q = 0; q < segs.length; q++) {
        const g = segs[q];
        if (x < g.x0 || x > g.x1 || y < g.y0 || y > g.y1) continue;
        const px = x - g.a[0], py = y - g.a[1];
        const d = px * g.nx + py * g.ny;
        const ad = d < 0 ? -d : d;
        if (ad >= g.R) continue;
        const t = (px * g.ux + py * g.uy) / g.len;
        const wt = g.w(t);
        if (wt <= 0) continue;
        const f = 1 - ad / g.R;
        const m = g.k * wt * f * f * d; // geser sampel menjauh dari sumbu
        ox += g.nx * m; oy += g.ny * m;
      }
      if (ox === 0 && oy === 0) continue;
      let sx = x + ox, sy = y + oy;
      if (sx < 0) sx = 0; else if (sx > W - 1.001) sx = W - 1.001;
      if (sy < 0) sy = 0; else if (sy > H - 1.001) sy = H - 1.001;
      const x0 = sx | 0, y0 = sy | 0, fx = sx - x0, fy = sy - y0;
      const a = (y0 * W + x0) * 4, b = a + 4, c = a + W * 4, e = c + 4;
      const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
      const j = (y * W + x) * 4;
      D[j] = src[a] * w00 + src[b] * w10 + src[c] * w01 + src[e] * w11;
      D[j + 1] = src[a + 1] * w00 + src[b + 1] * w10 + src[c + 1] * w01 + src[e + 1] * w11;
      D[j + 2] = src[a + 2] * w00 + src[b + 2] * w10 + src[c + 2] * w01 + src[e + 2] * w11;
    }
  }
}

/** Cocokkan pose ke wajah (hidung pose dekat hidung wajah) → index wajah atau -1 */
export function matchFace(poseLm, faces, W, H) {
  const n = poseLm[PL.nose];
  let best = -1, bd = Infinity;
  faces.forEach((f, i) => {
    const fn = f.lm[1];
    let x0 = 1, x1 = 0; for (const p of f.lm) { if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x; }
    const d = Math.hypot((n.x - fn.x) * W, (n.y - fn.y) * H);
    if (d < (x1 - x0) * W * 0.8 && d < bd) { bd = d; best = i; }
  });
  return best;
}

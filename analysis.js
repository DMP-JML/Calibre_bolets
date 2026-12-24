/* Calibre de bolets: analisi d'imatge (sense dependencies).
   Mateix procediment que calibre_bolets.py v0.7:
   1) regle blau (38 x 306 mm) -> escala px/mm i gradient de perspectiva al llarg del regle
   2) FastSAM-s (ONNX) -> mascares d'objectes
   3) filtre: forma (convexitat, el·lipse, residu d'encaix), color relatiu, mida, vores
   4) diametre = eix major de l'el·lipse / escala local
   Es fa servir tant al navegador com a Node (proves). */
(function (root) {
  'use strict';
  const CFG = {
    rulerW: 38, rulerL: 306, imgsz: 1024, conf: 0.2, iou: 0.6, maxDet: 300,
    minMM: 25, maxMM: 90, sol: 0.92, fill: 0.88, ar: 0.6, resid: 0.10, whiteS: 40,
  };

  // ---------- color ----------
  // HSV a l'escala d'OpenCV: H 0-180, S i V 0-255
  function hsvAt(d, i) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), c = mx - mn;
    let h = 0;
    if (c > 0) {
      if (mx === r) h = ((g - b) / c) % 6; else if (mx === g) h = (b - r) / c + 2; else h = (r - g) / c + 4;
      h *= 30; if (h < 0) h += 180;
    }
    return [h, mx === 0 ? 0 : (255 * c) / mx, mx];
  }

  // ---------- morfologia binaria (element quadrat, separable) ----------
  function morph(m, W, H, k, dilate) {
    const r = k >> 1, tmp = new Uint8Array(W * H), out = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
      const o = y * W;
      for (let x = 0; x < W; x++) {
        let v = dilate ? 0 : 1;
        for (let j = Math.max(0, x - r); j <= Math.min(W - 1, x + r); j++) {
          if (dilate) { if (m[o + j]) { v = 1; break; } } else if (!m[o + j]) { v = 0; break; }
        }
        tmp[o + x] = v;
      }
    }
    for (let x = 0; x < W; x++) {
      for (let y = 0; y < H; y++) {
        let v = dilate ? 0 : 1;
        for (let j = Math.max(0, y - r); j <= Math.min(H - 1, y + r); j++) {
          if (dilate) { if (tmp[j * W + x]) { v = 1; break; } } else if (!tmp[j * W + x]) { v = 0; break; }
        }
        out[y * W + x] = v;
      }
    }
    return out;
  }
  const close = (m, W, H, k) => morph(morph(m, W, H, k, true), W, H, k, false);
  const open = (m, W, H, k) => morph(morph(m, W, H, k, false), W, H, k, true);

  // Component amb forma de regle: allargat (llarg/ample 4,5–14) i ple (>= 75 % del rectangle)
  function rulerComponent(m, W, H) {
    const lab = new Int32Array(W * H), stack = new Int32Array(W * H), comps = [];
    let cur = 0;
    for (let s = 0; s < W * H; s++) {
      if (!m[s] || lab[s]) continue;
      cur++; let sp = 0, n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0; stack[sp++] = s; lab[s] = cur;
      while (sp) {
        const p = stack[--sp]; n++;
        const x = p % W, y = (p / W) | 0;
        sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
        if (x > 0 && m[p - 1] && !lab[p - 1]) { lab[p - 1] = cur; stack[sp++] = p - 1; }
        if (x < W - 1 && m[p + 1] && !lab[p + 1]) { lab[p + 1] = cur; stack[sp++] = p + 1; }
        if (y > 0 && m[p - W] && !lab[p - W]) { lab[p - W] = cur; stack[sp++] = p - W; }
        if (y < H - 1 && m[p + W] && !lab[p + W]) { lab[p + W] = cur; stack[sp++] = p + W; }
      }
      if (n < 2000) continue;
      const mx = sx / n, my = sy / n, cxx = sxx / n - mx * mx, cyy = syy / n - my * my, cxy = sxy / n - mx * my;
      const tr = cxx + cyy, dt = Math.sqrt(Math.max(0, (cxx - cyy) ** 2 / 4 + cxy * cxy));
      const L = Math.sqrt(12 * (tr / 2 + dt)), Wd = Math.sqrt(12 * Math.max(1e-6, tr / 2 - dt));
      comps.push({ id: cur, n, aspect: L / Wd, fill: n / (L * Wd) });
    }
    const ok = comps.filter((c) => c.aspect > 4.5 && c.aspect < 14 && c.fill > 0.75).sort((a, b) => b.n - a.n);
    if (!ok.length) return null;
    const out = new Uint8Array(W * H), id = ok[0].id;
    for (let i = 0; i < W * H; i++) out[i] = lab[i] === id ? 1 : 0;
    return { mask: out, n: ok[0].n };
  }

  function largestComponent(m, W, H) {
    const lab = new Int32Array(W * H), stack = new Int32Array(W * H);
    let best = -1, bestN = 0, cur = 0;
    for (let s = 0; s < W * H; s++) {
      if (!m[s] || lab[s]) continue;
      cur++; let sp = 0, n = 0; stack[sp++] = s; lab[s] = cur;
      while (sp) {
        const p = stack[--sp]; n++;
        const x = p % W, y = (p / W) | 0;
        if (x > 0 && m[p - 1] && !lab[p - 1]) { lab[p - 1] = cur; stack[sp++] = p - 1; }
        if (x < W - 1 && m[p + 1] && !lab[p + 1]) { lab[p + 1] = cur; stack[sp++] = p + 1; }
        if (y > 0 && m[p - W] && !lab[p - W]) { lab[p - W] = cur; stack[sp++] = p - W; }
        if (y < H - 1 && m[p + W] && !lab[p + W]) { lab[p + W] = cur; stack[sp++] = p + W; }
      }
      if (n > bestN) { bestN = n; best = cur; }
    }
    const out = new Uint8Array(W * H);
    if (best > 0) for (let i = 0; i < W * H; i++) out[i] = lab[i] === best ? 1 : 0;
    return { mask: out, n: bestN };
  }

  function median(a) { const s = Float64Array.from(a).sort(); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN; }
  function pct(a, p) { const s = Float64Array.from(a).sort(); const i = (s.length - 1) * p / 100, lo = Math.floor(i), hi = Math.ceil(i); return s[lo] + (s[hi] - s[lo]) * (i - lo); }

  // ---------- regle ----------
  function findRuler(img) {
    const { width: W, height: H, data: d } = img;
    let m = new Uint8Array(W * H);
    for (let i = 0, p = 0; p < W * H; p++, i += 4) {
      const [h, s, v] = hsvAt(d, i);
      m[p] = h > 90 && h < 118 && s > 110 && v > 70 ? 1 : 0;
    }
    // Hi pot haver caixes blaves: triem la taca que té forma de regle (rectangle llarg i ple),
    // no la més gran. Si el regle toca la caixa, provem sense tancar forats i amb un color més estricte.
    let mask = null, n = 0;
    const strict = new Uint8Array(W * H);
    for (let i = 0, p = 0; p < W * H; p++, i += 4) if (m[p]) { const [, s, v] = hsvAt(d, i); strict[p] = s > 150 && v > 110 ? 1 : 0; }
    for (const mm of [() => open(close(m, W, H, 9), W, H, 5), () => open(m, W, H, 5), () => open(strict, W, H, 5)]) {
      const r = rulerComponent(mm(), W, H);
      if (r) { mask = r.mask; n = r.n; break; }
    }
    if (!mask) throw new Error("No trobo el regle blau a la foto (o no es distingeix de la caixa)");
    // eixos principals
    let sx = 0, sy = 0;
    for (let p = 0; p < W * H; p++) if (mask[p]) { sx += p % W; sy += (p / W) | 0; }
    const mx = sx / n, my = sy / n;
    let cxx = 0, cyy = 0, cxy = 0;
    for (let p = 0; p < W * H; p++) if (mask[p]) { const dx = p % W - mx, dy = ((p / W) | 0) - my; cxx += dx * dx; cyy += dy * dy; cxy += dx * dy; }
    const th = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
    const ux = Math.cos(th), uy = Math.sin(th);
    // projeccions: u al llarg, v a traves
    let umin = 1e9, umax = -1e9;
    const U = [], V = [];
    for (let p = 0; p < W * H; p++) if (mask[p]) {
      const dx = p % W - mx, dy = ((p / W) | 0) - my, u = dx * ux + dy * uy, v = -dx * uy + dy * ux;
      U.push(u); V.push(v); if (u < umin) umin = u; if (u > umax) umax = u;
    }
    const nb = Math.ceil(umax - umin) + 1, vmin = new Float64Array(nb).fill(1e9), vmax = new Float64Array(nb).fill(-1e9);
    for (let i = 0; i < U.length; i++) { const b = Math.round(U[i] - umin); if (V[i] < vmin[b]) vmin[b] = V[i]; if (V[i] > vmax[b]) vmax[b] = V[i]; }
    // amplada a 120 seccions
    const pos = [], wid = [];
    for (let k = 0; k < 120; k++) {
      const t = umin + 10 + (umax - umin - 20) * k / 119, b = Math.round(t - umin);
      if (vmax[b] < vmin[b]) continue;
      pos.push(t); wid.push(vmax[b] - vmin[b] + 1);
    }
    const med = median(wid);
    let keep = wid.map(w => Math.abs(w - med) / med < 0.08), c0 = med, c1 = 0;
    for (let it = 0; it < 3; it++) {
      let n2 = 0, st = 0, sw = 0, stt = 0, stw = 0;
      for (let i = 0; i < pos.length; i++) if (keep[i]) { n2++; st += pos[i]; sw += wid[i]; stt += pos[i] * pos[i]; stw += pos[i] * wid[i]; }
      const den = n2 * stt - st * st; c1 = den ? (n2 * stw - st * sw) / den : 0; c0 = (sw - c1 * st) / n2;
      keep = wid.map((w, i) => Math.abs(w - (c0 + c1 * pos[i])) / (c0 + c1 * pos[i]) < 0.02);
    }
    const valid = keep.filter(Boolean).length;
    // longitud: perfils a prop de l'eix central
    const half = c0 / 4, lens = [];
    const vb = new Map();
    for (let i = 0; i < U.length; i++) if (Math.abs(V[i]) <= half) {
      const k = Math.round(V[i]); const e = vb.get(k); if (!e) vb.set(k, [U[i], U[i]]); else { if (U[i] < e[0]) e[0] = U[i]; if (U[i] > e[1]) e[1] = U[i]; }
    }
    vb.forEach(e => lens.push(e[1] - e[0] + 1));
    const Lpx = median(lens);
    const uc = (umin + umax) / 2;
    const f = (Lpx / CFG.rulerL) / ((c0 + c1 * uc) / CFG.rulerW);
    const s0 = c0 / CFG.rulerW * f, s1 = c1 / CFG.rulerW * f;
    // escala en un punt: segons la seva posicio al llarg de l'eix del regle
    const scaleAt = (x, y) => s0 + s1 * ((x - mx) * ux + (y - my) * uy);
    const excl = morph(mask, W, H, 15, true);
    const ends = [umin, umax].map(u => [mx + u * ux, my + u * uy]);
    return {
      scaleAt, excl, valid, total: pos.length, Lpx, wpx: c0 + c1 * uc,
      byLen: Lpx / CFG.rulerL, byWid: (c0 + c1 * uc) / CFG.rulerW,
      persp: (s0 + s1 * umax) / (s0 + s1 * umin) - 1, ends, center: [mx, my], angle: th,
    };
  }

  // ---------- model ----------
  function preprocess(img) {
    const { width: W, height: H, data: d } = img, S = CFG.imgsz;
    const r = S / Math.max(W, H), nw = Math.round(W * r), nh = Math.round(H * r);
    const px = Math.floor((S - nw) / 2), py = Math.floor((S - nh) / 2);
    const t = new Float32Array(3 * S * S).fill(114 / 255);
    for (let y = 0; y < nh; y++) {
      const sy = Math.min(H - 1, (y + 0.5) / r - 0.5);
      const y0 = Math.max(0, Math.floor(sy)), y1 = Math.min(H - 1, y0 + 1), fy = Math.max(0, sy - y0);
      for (let x = 0; x < nw; x++) {
        const sx = Math.min(W - 1, (x + 0.5) / r - 0.5);
        const x0 = Math.max(0, Math.floor(sx)), x1 = Math.min(W - 1, x0 + 1), fx = Math.max(0, sx - x0);
        const o = (y + py) * S + x + px;
        for (let c = 0; c < 3; c++) {
          const a = d[(y0 * W + x0) * 4 + c], b = d[(y0 * W + x1) * 4 + c], e = d[(y1 * W + x0) * 4 + c], g = d[(y1 * W + x1) * 4 + c];
          t[c * S * S + o] = ((a * (1 - fx) + b * fx) * (1 - fy) + (e * (1 - fx) + g * fx) * fy) / 255;
        }
      }
    }
    return { tensor: t, r, px, py };
  }

  function iouBox(a, b) {
    const x1 = Math.max(a[0], b[0]), y1 = Math.max(a[1], b[1]), x2 = Math.min(a[2], b[2]), y2 = Math.min(a[3], b[3]);
    const i = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
    return i / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i);
  }

  function decode(out0, out1, pre, W, H) {
    const N = out0.length / 37, S = CFG.imgsz, dets = [];
    for (let i = 0; i < N; i++) {
      const conf = out0[4 * N + i];
      if (conf < CFG.conf) continue;
      const cx = out0[i], cy = out0[N + i], w = out0[2 * N + i], h = out0[3 * N + i];
      dets.push({ conf, i, box: [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2] });
    }
    dets.sort((a, b) => b.conf - a.conf);
    const kept = [];
    for (const d of dets) {
      if (kept.length >= CFG.maxDet) break;
      if (kept.every(k => iouBox(k.box, d.box) <= CFG.iou)) kept.push(d);
    }
    const P = 256, pr = S / P;
    return kept.map(d => {
      const coef = new Float32Array(32);
      for (let c = 0; c < 32; c++) coef[c] = out0[(5 + c) * N + d.i];
      // caixa en coordenades de la imatge de treball
      const b = d.box.map((v, k) => (v - (k % 2 ? pre.py : pre.px)) / pre.r);
      const x0 = Math.max(0, Math.floor(b[0])), y0 = Math.max(0, Math.floor(b[1]));
      const x1 = Math.min(W - 1, Math.ceil(b[2])), y1 = Math.min(H - 1, Math.ceil(b[3]));
      // logit al reticle del prototip (256x256) dins la caixa (+1 de marge per interpolar)
      const gx0 = Math.max(0, Math.floor((x0 * pre.r + pre.px) / pr) - 1), gy0 = Math.max(0, Math.floor((y0 * pre.r + pre.py) / pr) - 1);
      const gx1 = Math.min(P - 1, Math.ceil((x1 * pre.r + pre.px) / pr) + 1), gy1 = Math.min(P - 1, Math.ceil((y1 * pre.r + pre.py) / pr) + 1);
      const gw = gx1 - gx0 + 1, gh = gy1 - gy0 + 1, lg = new Float32Array(gw * gh);
      for (let gy = gy0; gy <= gy1; gy++) for (let gx = gx0; gx <= gx1; gx++) {
        let s = 0; const o = gy * P + gx;
        for (let c = 0; c < 32; c++) s += coef[c] * out1[c * P * P + o];
        lg[(gy - gy0) * gw + gx - gx0] = s;
      }
      const mw = x1 - x0 + 1, mh = y1 - y0 + 1, m = new Uint8Array(mw * mh);
      for (let y = y0; y <= y1; y++) {
        if (y < b[1] || y > b[3]) continue;
        const gyf = Math.min(gh - 1.001, Math.max(0, (y * pre.r + pre.py) / pr - 0.5 - gy0));
        const a0 = Math.floor(gyf), fy = gyf - a0;
        for (let x = x0; x <= x1; x++) {
          if (x < b[0] || x > b[2]) continue;
          const gxf = Math.min(gw - 1.001, Math.max(0, (x * pre.r + pre.px) / pr - 0.5 - gx0));
          const c0 = Math.floor(gxf), fx = gxf - c0;
          const v = (lg[a0 * gw + c0] * (1 - fx) + lg[a0 * gw + c0 + 1] * fx) * (1 - fy) + (lg[(a0 + 1) * gw + c0] * (1 - fx) + lg[(a0 + 1) * gw + c0 + 1] * fx) * fy;
          if (v > 0) m[(y - y0) * mw + x - x0] = 1;
        }
      }
      return { conf: d.conf, x0, y0, w: mw, h: mh, m, box: b };
    });
  }

  // ---------- geometria ----------
  function hullArea(pts) {
    const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (p.length < 3) return 0;
    const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lo = [], up = [];
    for (const q of p) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
    for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
    const h = lo.slice(0, -1).concat(up.slice(0, -1));
    let a = 0; for (let i = 0; i < h.length; i++) { const j = (i + 1) % h.length; a += h[i][0] * h[j][1] - h[j][0] * h[i][1]; }
    return Math.abs(a) / 2;
  }

  // Ajust directe d'el·lipse per minims quadrats (Fitzgibbon / Halir-Flusser)
  function fitEllipse(pts) {
    let mx = 0, my = 0; for (const p of pts) { mx += p[0]; my += p[1]; } mx /= pts.length; my /= pts.length;
    let sc = 0; for (const p of pts) sc += Math.abs(p[0] - mx) + Math.abs(p[1] - my); sc = sc / pts.length || 1;
    const S1 = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], S2 = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], S3 = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (const p of pts) {
      const x = (p[0] - mx) / sc, y = (p[1] - my) / sc, d1 = [x * x, x * y, y * y], d2 = [x, y, 1];
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { S1[i][j] += d1[i] * d1[j]; S2[i][j] += d1[i] * d2[j]; S3[i][j] += d2[i] * d2[j]; }
    }
    const inv3 = (A) => {
      const [a, b, c] = A[0], [d, e, f] = A[1], [g, h, i] = A[2];
      const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
      return [[(e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det], [(f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det], [(d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det]];
    };
    const mul = (A, B) => A.map(r => B[0].map((_, j) => r.reduce((s, v, k) => s + v * B[k][j], 0)));
    const tr = (A) => A[0].map((_, j) => A.map(r => r[j]));
    const T = mul(inv3(S3), tr(S2)).map(r => r.map(v => -v));
    const M = mul(S2, T).map((r, i) => r.map((v, j) => v + S1[i][j]));
    const M2 = [M[2].map(v => v / 2), M[1].map(v => -v), M[0].map(v => v / 2)];
    // vectors propis 3x3: valors propis amb el polinomi caracteristic i vector per producte creuat
    const A = M2, a2 = -(A[0][0] + A[1][1] + A[2][2]);
    const a1 = A[0][0] * A[1][1] - A[0][1] * A[1][0] + A[0][0] * A[2][2] - A[0][2] * A[2][0] + A[1][1] * A[2][2] - A[1][2] * A[2][1];
    const a0 = -(A[0][0] * (A[1][1] * A[2][2] - A[1][2] * A[2][1]) - A[0][1] * (A[1][0] * A[2][2] - A[1][2] * A[2][0]) + A[0][2] * (A[1][0] * A[2][1] - A[1][1] * A[2][0]));
    const roots = cubicRoots(a2, a1, a0);
    let best = null;
    for (const lam of roots) {
      const B = A.map((r, i) => r.map((v, j) => v - (i === j ? lam : 0)));
      const cands = [cross(B[0], B[1]), cross(B[0], B[2]), cross(B[1], B[2])];
      let v = cands.reduce((s, c) => (norm(c) > norm(s) ? c : s));
      if (norm(v) === 0) continue;
      const con = 4 * v[0] * v[2] - v[1] * v[1];
      const cn = con / (norm(v) ** 2);
      if (con > 0 && (!best || cn > best.c)) best = { v, lam, c: cn };
    }
    if (!best) return null;
    const a = best.v, b = mul(T, [[a[0]], [a[1]], [a[2]]]).map(r => r[0]);
    // coeficients A x^2 + B xy + C y^2 + D x + E y + F = 0 a l'espai normalitzat
    const [Ac, Bc, Cc, Dc, Ec, Fc] = [a[0], a[1], a[2], b[0], b[1], b[2]];
    const den = Bc * Bc - 4 * Ac * Cc;
    const x0 = (2 * Cc * Dc - Bc * Ec) / den, y0 = (2 * Ac * Ec - Bc * Dc) / den;
    const F0 = Ac * x0 * x0 + Bc * x0 * y0 + Cc * y0 * y0 + Dc * x0 + Ec * y0 + Fc;
    const q = Math.sqrt((Ac - Cc) ** 2 + Bc * Bc);
    const l1 = (Ac + Cc - q) / 2, l2 = (Ac + Cc + q) / 2; // l1 <= l2
    const r1 = Math.sqrt(-F0 / l1), r2 = Math.sqrt(-F0 / l2); // r1 = semieix major
    let ang = Math.abs(Bc) < 1e-12 ? (Ac <= Cc ? 0 : Math.PI / 2) : Math.atan2(l1 - Ac, Bc / 2);
    if (!isFinite(r1) || !isFinite(r2)) return null;
    return { cx: x0 * sc + mx, cy: y0 * sc + my, maj: 2 * r1 * sc, min: 2 * r2 * sc, ang };
  }
  function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
  function norm(v) { return Math.hypot(v[0], v[1], v[2]); }
  function cubicRoots(a, b, c) { // x^3 + a x^2 + b x + c
    const p = b - a * a / 3, q = 2 * a ** 3 / 27 - a * b / 3 + c, D = (q / 2) ** 2 + (p / 3) ** 3;
    if (D > 0) { const u = Math.cbrt(-q / 2 + Math.sqrt(D)), v = Math.cbrt(-q / 2 - Math.sqrt(D)); return [u + v - a / 3]; }
    const r = Math.sqrt(-p / 3), phi = Math.acos(Math.max(-1, Math.min(1, -q / 2 / (r ** 3 || 1e-30))));
    return [0, 1, 2].map(k => 2 * r * Math.cos((phi + 2 * Math.PI * k) / 3) - a / 3);
  }

  function shape(o) {
    const { w, h, m } = o;
    // component mes gran (8-connex) i forats omplerts (com el contorn exterior d'OpenCV)
    const lab = new Int32Array(w * h), st = new Int32Array(w * h); let best = 0, bestN = 0, cur = 0;
    for (let s = 0; s < w * h; s++) {
      if (!m[s] || lab[s]) continue; cur++; let sp = 0, n = 0; st[sp++] = s; lab[s] = cur;
      while (sp) {
        const p = st[--sp]; n++; const x = p % w, y = (p / w) | 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const q = yy * w + xx; if (m[q] && !lab[q]) { lab[q] = cur; st[sp++] = q; }
        }
      }
      if (n > bestN) { bestN = n; best = cur; }
    }
    if (!best) return null;
    const ext = new Uint8Array(w * h); let sp = 0;
    const push = (q) => { if (!ext[q] && lab[q] !== best) { ext[q] = 1; st[sp++] = q; } };
    for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
    while (sp) {
      const p = st[--sp], x = p % w, y = (p / w) | 0;
      if (x > 0) push(p - 1); if (x < w - 1) push(p + 1); if (y > 0) push(p - w); if (y < h - 1) push(p + w);
    }
    const fm = new Uint8Array(w * h); let area = 0;
    for (let i = 0; i < w * h; i++) if (!ext[i]) { fm[i] = 1; area++; }
    const pts = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x; if (!fm[i]) continue;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || !fm[i - 1] || !fm[i + 1] || !fm[i - w] || !fm[i + w]) pts.push([x + o.x0, y + o.y0]);
    }
    if (pts.length < 20) return null;
    const ca = area - pts.length / 2;
    const el = fitEllipse(pts); if (!el) return null;
    const hull = hullArea(pts);
    const c = Math.cos(el.ang), s = Math.sin(el.ang), res = [];
    for (const p of pts) {
      const dx = p[0] - el.cx, dy = p[1] - el.cy, xr = dx * c + dy * s, yr = -dx * s + dy * c;
      res.push(Math.abs(Math.sqrt((xr / (el.maj / 2)) ** 2 + (yr / (el.min / 2)) ** 2) - 1));
    }
    return { fm, area, ca, pts, el, sol: ca / hull, fill: ca / (Math.PI * el.maj * el.min / 4), resid: pct(res, 90) };
  }

  // ---------- filtre i mesura ----------
  function measure(img, ruler, objs) {
    const { width: W, height: H, data: d } = img;
    const cands = [], rej = []; measure.rej = rej;
    for (const o of objs) {
      const scale = ruler.scaleAt(o.x0 + o.w / 2, o.y0 + o.h / 2);
      const bmm = Math.max(o.box[2] - o.box[0], o.box[3] - o.box[1]) / scale;
      if (bmm < CFG.minMM * 0.8 || bmm > CFG.maxMM * 1.2) continue;
      const sh = shape(o); if (!sh) continue;
      let ov = 0; for (let y = 0; y < o.h; y++) for (let x = 0; x < o.w; x++) if (sh.fm[y * o.w + x] && ruler.excl[(y + o.y0) * W + x + o.x0]) ov++;
      const e = sh.el, mm = e.maj / ruler.scaleAt(e.cx, e.cy);
      const edge = o.x0 <= 2 || o.y0 <= 2 || o.x0 + o.w >= W - 2 || o.y0 + o.h >= H - 2;
      const ok = sh.area >= 300 && ov <= 0.05 * sh.area && sh.sol > CFG.sol && sh.fill > CFG.fill &&
        !edge && e.min / e.maj > CFG.ar && mm > CFG.minMM && mm < CFG.maxMM && sh.resid <= CFG.resid;
      if (!ok) {
        if (CFG.debug) rej.push({ el: e, mm, why: [ov > 0.05 * sh.area && 'regle', sh.sol <= CFG.sol && 'sol', sh.fill <= CFG.fill && 'fill', edge && 'vora', e.min / e.maj <= CFG.ar && 'ar', !(mm > CFG.minMM && mm < CFG.maxMM) && 'mida', sh.resid > CFG.resid && 'resid'].filter(Boolean), sol: sh.sol, fill: sh.fill, resid: sh.resid, ar: e.min / e.maj });
        continue;
      }
      const S = [], V = [], Hh = [];
      for (let y = 0; y < o.h; y++) for (let x = 0; x < o.w; x++) if (sh.fm[y * o.w + x]) {
        const hv = hsvAt(d, ((y + o.y0) * W + x + o.x0) * 4); Hh.push(hv[0]); S.push(hv[1]); V.push(hv[2]);
      }
      cands.push({ o, sh, mm, q: sh.sol * sh.fill, S, V, h: median(Hh) });
    }
    if (!cands.length) return [];
    const all = []; for (const c of cands) for (const s of c.S) all.push(s);
    const ref = median(all);
    // Bolet de color (marró): el barret és més saturat que la tija i el fons -> filtre per saturació.
    // Bolet blanc: la saturació no distingeix res -> filtre per lluminositat (tapats i ombres surten foscos).
    const refH = median(cands.map(c => c.h));
    const white = ref < CFG.whiteS;
    let refV = 0;
    if (white) { const av = []; for (const c of cands) av.push(median(c.V)); refV = median(av); }
    const ok = cands.filter(c => {
      const r = colourOk(c); if (!r && CFG.debug) rej.push({ el: c.sh.el, mm: c.mm, why: ['color'] }); return r;
    });
    function colourOk(c) {
      // sense filtre de saturació (xiitake: el barret i les làmines compten): només ombra i color d'un altre objecte
      if (CFG.colour === false) { const dh = Math.abs(c.h - refH); return median(c.V) > 90 && Math.min(dh, 180 - dh) < 20; }
      if (white) {
        const dark = c.V.filter(v => v < 0.7 * refV).length / c.V.length;
        return median(c.V) > 0.8 * refV && median(c.V) > 90 && dark < 0.2;
      }
      const low = c.S.filter(s => s < 0.55 * ref).length / c.S.length;
      return median(c.S) > 0.75 * ref && median(c.V) > 90 && low < 0.2;
    }
    measure.mode = white ? 'blanc' : 'color';
    measure.refS = ref;
    ok.sort((a, b) => b.q - a.q);
    const keep = [];
    for (const c of ok) {
      let dup = false;
      for (const k of keep) {
        const ax0 = Math.max(c.o.x0, k.o.x0), ay0 = Math.max(c.o.y0, k.o.y0), ax1 = Math.min(c.o.x0 + c.o.w, k.o.x0 + k.o.w), ay1 = Math.min(c.o.y0 + c.o.h, k.o.y0 + k.o.h);
        if (ax1 <= ax0 || ay1 <= ay0) continue;
        let inter = 0;
        for (let y = ay0; y < ay1; y++) for (let x = ax0; x < ax1; x++)
          if (c.sh.fm[(y - c.o.y0) * c.o.w + x - c.o.x0] && k.sh.fm[(y - k.o.y0) * k.o.w + x - k.o.x0]) inter++;
        if (inter > 0.3 * Math.min(c.sh.ca, k.sh.ca)) { dup = true; break; }
      }
      if (!dup) keep.push(c);
    }
    keep.sort((a, b) => Math.round(a.sh.el.cy / 60) - Math.round(b.sh.el.cy / 60) || a.sh.el.cx - b.sh.el.cx);
    return keep.map((c, i) => ({ n: i + 1, mm: c.mm, el: c.sh.el, pts: c.sh.pts, resid: c.sh.resid }));
  }

  function stats(v) {
    if (!v.length) return null;
    const s = v.reduce((a, b) => a + b, 0) / v.length;
    return { n: v.length, min: Math.min(...v), max: Math.max(...v), mean: s, p10: pct(v, 10), p90: pct(v, 90) };
  }

  // img: {width,height,data RGBA}; run: async (Float32Array 1x3xSxS) -> {out0, out1}
  // Paràmetres per producte (la resta, els de CFG)
  // spec: rang de calibre acceptat (mm). La resta són paràmetres de detecció propis del producte.
  const PRODUCTS = {
    'Xampinyó granel': { spec: [40, 70] },
    'Xampinyó safata gran': { spec: [40, 70] },
    'Xampinyó safata petita': { spec: [30, 50] },
    'Crimini calibrat': { spec: [42, 55] },
    'Portobello granel': { spec: [30, 65] },
    'Xiitake': { spec: [40, 80], colour: false, resid: 0.14, minMM: 30 },
  };
  async function analyse(img, run, log = () => {}, product) {
    const base = { ...CFG }; const { spec, ...pcfg } = PRODUCTS[product] || {}; Object.assign(CFG, pcfg);
    try { return await analyse0(img, run, log); } finally { for (const k of Object.keys(CFG)) if (!(k in base)) delete CFG[k]; Object.assign(CFG, base); }
  }
  async function analyse0(img, run, log) {
    await log('Buscant el regle…');
    const ruler = findRuler(img);
    await log('Detectant bolets (pot trigar uns segons)…');
    const pre = preprocess(img);
    const { out0, out1 } = await run(pre.tensor);
    await log('Mesurant…');
    const objs = decode(out0, out1, pre, img.width, img.height);
    const items = measure(img, ruler, objs);
    return { ruler, items, nObjs: objs.length, mode: measure.mode, refS: measure.refS };
  }

  // Classificació respecte del rang del producte. El calibre s'arrodoneix al mm (com es mostra) i
  // els bolets a menys de MARGIN mm d'un límit són dubtosos (dins de l'error de l'eina, ~2,5 mm).
  const MARGIN = 2.5;
  function classify(d, spec) {
    if (!spec) return null;
    const r = Math.round(d), [lo, hi] = spec;
    // in: segur dins · din: dubtós però mesura dins · dout: dubtós però mesura fora · out: segur fora
    if (r < lo - MARGIN || r > hi + MARGIN) return 'out';
    if (r < lo || r > hi) return 'dout';
    if (r < lo + MARGIN || r > hi - MARGIN) return 'din';
    return 'in';
  }
  root.Calibre = { CFG, PRODUCTS, MARGIN, classify, analyse, findRuler, preprocess, decode, measure, stats, fitEllipse, pct };
})(typeof self !== 'undefined' ? self : globalThis);

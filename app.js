{
  const $ = (id) => document.getElementById(id);
  const C = window.Calibre;
  // Model en trossos: a Claude en base64 (.txt); a la versió independent, binari en trossos petits (window.MODEL_PARTS)
  const RAW = !!window.MODEL_PARTS;
  const MODEL = window.MODEL_PARTS || ['model.b64.1.txt', 'model.b64.2.txt', 'model.b64.3.txt'];
  const MODEL_SIZE = window.MODEL_BYTES || 63516804; // mida total dels trossos
  const CLS_COL = { in: '#2fd65f', din: '#b4f5c4', dout: '#ffb0a8', out: '#ff3b30' };
  const CLS_REP = { in: '#2fd65f', din: '#2fd65f', dout: '#ff3b30', out: '#ff3b30' }; // informe: dos colors
  const COLORS = ['#ff8a30', '#00c8ff', '#7be15a', '#ff50c8', '#ffe600', '#3c78ff', '#ff4646', '#3cffbe', '#b45aff', '#ffffff'];
  const MAXSIDE = 2000;

  let session = null, img = null, res = null, off = new Set(), zone = null, zoneMode = false, drag = null;
  // Cua de fotos: cada una guarda el seu estat (resultat, descartats, zona, afegida)
  const photos = []; let cur = -1, busy = false, product = '';

  // ---------- fotos desades al dispositiu (IndexedDB), només les del lot obert ----------
  const PDB = (() => {
    let dbp = null;
    const db = () => (dbp ||= new Promise((ok, ko) => {
      const r = indexedDB.open('calibre-fotos', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('fotos', { keyPath: 'id' });
      r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error);
    }));
    const tx = async (mode, fn) => { const d = await db(); return new Promise((ok, ko) => { const t = d.transaction('fotos', mode), s = t.objectStore('fotos'), out = fn(s); t.oncomplete = () => ok(out && out.result); t.onerror = () => ko(t.error); }); };
    return {
      put: (rec) => tx('readwrite', (s) => s.put(rec)).catch(() => {}),
      patch: async (id, f) => { try { const d = await db(); const t = d.transaction('fotos', 'readwrite'), s = t.objectStore('fotos'), g = s.get(id); g.onsuccess = () => { if (g.result) s.put({ ...g.result, ...f }); }; } catch (e) { /* res */ } },
      del: (id) => tx('readwrite', (s) => s.delete(id)).catch(() => {}),
      all: () => tx('readonly', (s) => s.getAll()).catch(() => []),
      keepOnly: async (lotId) => { for (const r of await PDB.all()) if (r.lot !== lotId) await PDB.del(r.id); },
    };
  })();
  const lotId = () => window.CalibreLots?.lotId?.() || '';
  const lean = (res) => ({ ruler: (({ ends, byLen, byWid, persp, valid, total }) => ({ ends, byLen, byWid, persp, valid, total }))(res.ruler), items: res.items.map((it) => ({ n: it.n, mm: it.mm, el: it.el })), mode: res.mode });
  function storePhoto(p) {
    if (p.state !== 'done' || !p.res || !p.res.items.length) return;
    const lid = lotId(); if (!lid) return;
    p.canvas.toBlob((blob) => blob && PDB.put({ id: p.id, lot: lid, ts: Date.now(), name: p.name, thumb: p.thumb, msg: p.msg, blob, res: lean(p.res), off: [...p.off], zone: p.zone, product }), 'image/jpeg', 0.85);
  }
  async function restorePhotos(lid) {
    for (const p of photos) PDB.patch(p.id, { lot: lid }); // fotos fetes abans de recuperar el lot
    const recs = (await PDB.all()).filter((r) => r.lot === lid && r.product === product).sort((a, b) => a.ts - b.ts);
    let n = 0;
    for (const r of recs) {
      if (photos.some((p) => p.id === r.id)) continue;
      try {
        const bmp = await createImageBitmap(r.blob), c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
        const g = c.getContext('2d'); g.drawImage(bmp, 0, 0);
        photos.push({ id: r.id, canvas: c, data: g.getImageData(0, 0, c.width, c.height), name: r.name, thumb: r.thumb, state: 'done', res: r.res, off: new Set(r.off), zone: r.zone, msg: r.msg });
        n++;
      } catch (e) { /* foto il·legible: la saltem */ }
    }
    if (n) { renderQueue(); if (cur < 0) select(0); }
    return n;
  }

  const status = (t) => { $('status').textContent = t; };
  const prog = (f) => { $('prog').style.width = Math.round(f * 100) + '%'; };
  const tick = () => new Promise((r) => setTimeout(r, 30));

  async function fetchModel() {
    let cache = null;
    try { cache = await caches.open('calibre-bolets-v1'); } catch (e) { cache = null; }
    const parts = []; let got = 0;
    for (const name of MODEL) {
      let resp = null;
      try { resp = cache && (await cache.match(name)); } catch (e) { resp = null; }
      let fromCache = !!resp;
      if (!resp) resp = await fetch(name);
      if (!resp.ok) throw new Error('No puc baixar el model (' + resp.status + ')');
      const reader = resp.clone().body.getReader(); const chunks = [];
      for (;;) {
        const { done, value } = await reader.read(); if (done) break;
        chunks.push(value); got += value.length;
        prog(got / MODEL_SIZE);
        status(fromCache ? 'Carregant el model…' : 'Baixant el model de detecció (només el primer cop): ' + (got / 1e6).toFixed(1) + ' de ' + (MODEL_SIZE / 1e6).toFixed(0) + ' MB');
      }
      if (!fromCache && cache) { try { await cache.put(name, resp); } catch (e) { /* sense memòria cau */ } }
      parts.push(...chunks);
    }
    const txt = new Uint8Array(got); let o = 0; for (const c of parts) { txt.set(c, o); o += c.length; }
    if (RAW) return txt;
    // base64 -> bytes (per trossos, per no fer servir cadenes enormes)
    const T = new Uint8Array(128); 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'.split('').forEach((ch, i) => (T[ch.charCodeAt(0)] = i));
    let n = got; while (n && (txt[n - 1] === 61 || txt[n - 1] < 33)) n--;
    const out = new Uint8Array(Math.floor(n * 3 / 4)); let j = 0, acc = 0, bits = 0;
    for (let i = 0; i < n; i++) { const c = txt[i]; if (c < 43) continue; acc = (acc << 6) | T[c]; bits += 6; if (bits >= 8) { bits -= 8; out[j++] = (acc >> bits) & 255; } }
    return out.subarray(0, j);
  }

  async function loadModel() {
    try {
      ort.env.wasm.wasmPaths = new URL('./', location.href).href;
      ort.env.wasm.numThreads = 1;
      // Versió independent: el motor (.wasm) també ve en trossos petits per poder-lo pujar a GitHub per la web
      if (window.WASM_PARTS) {
        const bufs = await Promise.all(window.WASM_PARTS.map(async (u) => { const r = await fetch(u); if (!r.ok) throw new Error('No puc baixar ' + u); return new Uint8Array(await r.arrayBuffer()); }));
        const w = new Uint8Array(bufs.reduce((a, b) => a + b.length, 0)); let o = 0; for (const b of bufs) { w.set(b, o); o += b.length; }
        ort.env.wasm.wasmBinary = w.buffer;
      }
      const bytes = await fetchModel();
      status('Preparant el model…');
      try { ort.env.wasm.proxy = true; session = await ort.InferenceSession.create(bytes); }
      catch (e) { ort.env.wasm.proxy = false; session = await ort.InferenceSession.create(bytes); }
      prog(1); status(cur >= 0 ? photoStatus(photos[cur]) : 'A punt. Fes una foto o tria-les de la galeria.');
      pump();
    } catch (e) { status('Error carregant el model: ' + e.message); }
  }

  const runModel = async (tensor) => {
    const r = await session.run({ images: new ort.Tensor('float32', tensor, [1, 3, 1024, 1024]) });
    return { out0: r.output0.data, out1: r.output1.data };
  };

  const loadImage = (f) => new Promise((ok, ko) => {
    const url = URL.createObjectURL(f), im = new Image();
    im.onload = () => {
      const k = Math.min(1, MAXSIDE / Math.max(im.naturalWidth, im.naturalHeight));
      const w = Math.round(im.naturalWidth * k), h = Math.round(im.naturalHeight * k);
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(im, 0, 0, w, h);
      const t = document.createElement('canvas'), tk = 96 / Math.max(w, h); t.width = Math.round(w * tk); t.height = Math.round(h * tk);
      t.getContext('2d').drawImage(c, 0, 0, t.width, t.height);
      URL.revokeObjectURL(url);
      ok({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7), canvas: c, data: g.getImageData(0, 0, w, h), name: f.name, thumb: t.toDataURL('image/jpeg', 0.7), state: 'wait', res: null, off: new Set(), zone: null, msg: '' });
    };
    im.onerror = () => { URL.revokeObjectURL(url); ko(new Error('No puc obrir ' + f.name)); };
    im.src = url;
  });

  const onFiles = async (ev) => {
    const files = [...ev.target.files]; ev.target.value = ''; if (!files.length) return;
    const first = photos.length;
    for (const f of files) {
      try { photos.push(await loadImage(f)); } catch (e) { status(e.message); }
      renderQueue();
    }
    if (photos.length > first && (cur < 0 || ev.target.id === 'cam')) select(first);
    if (!session) status('Fotos carregades. Esperant el model…');
    pump();
  };
  $('file').addEventListener('change', onFiles);
  $('cam').addEventListener('change', onFiles);

  function save() { if (cur >= 0) { Object.assign(photos[cur], { off, zone }); sync(photos[cur]); PDB.patch(photos[cur].id, { off: [...off], zone }); } }
  // Envia al lot els diàmetres que compten d'aquesta foto
  function sync(p) {
    if (p.state !== 'done' || !p.res) return;
    const z = p.zone, inz = (it) => !z || (it.el.cx >= z[0] && it.el.cx <= z[2] && it.el.cy >= z[1] && it.el.cy <= z[3]);
    window.CalibreLots?.setBox(p.id, p.name, p.res.items.filter((it) => !p.off.has(it.n) && inz(it)).map((it) => it.mm));
  }
  function dropAt(i) {
    const [p] = photos.splice(i, 1); window.CalibreLots?.removeBox(p.id); PDB.del(p.id);
    if (cur === i) { cur = -1; if (photos.length) select(Math.min(i, photos.length - 1)); else showEmpty(); }
    else { if (cur > i) cur--; renderQueue(); }
  }
  function showEmpty() {
    img = null; res = null; off = new Set(); zone = null;
    $('empty').hidden = false; $('cv').hidden = true; ['zone', 'reset', 'copy', 'drop'].forEach((k) => ($(k).disabled = true));
    status(session ? 'A punt. Fes una foto o tria-les de la galeria.' : 'Carregant el model…'); render(); renderQueue();
  }
  function select(i) {
    save(); cur = i; const p = photos[i];
    img = p; res = p.res; off = p.off; zone = p.zone;
    if (zoneMode) { zoneMode = false; $('zone').setAttribute('aria-pressed', 'false'); $('zonehelp').hidden = true; $('stage').classList.remove('fit'); $('stage').style.touchAction = 'pan-y'; }
    ['zone', 'reset', 'copy'].forEach((k) => ($(k).disabled = !res)); $('drop').disabled = false;
    $('empty').hidden = true; $('cv').hidden = false;
    status(photoStatus(p)); draw(); render(); renderQueue();
  }
  const photoStatus = (p) => p.state === 'done' ? p.msg : p.state === 'run' ? 'Analitzant…' : p.state === 'err' ? p.msg : 'A la cua: s\'analitzarà en acabar les anteriors.';

  // Analitza les fotos pendents una darrere l'altra
  async function pump() {
    if (!product) { if (photos.length) status('Tria el producte (quadre del lot) per començar a mesurar.'); return; }
    if (busy || !session) return;
    busy = true;
    for (let p; (p = photos.find((x) => x.state === 'wait'));) {
      p.state = 'run'; renderQueue();
      const t0 = performance.now(), prod = product;
      try {
        p.res = await C.analyse({ width: p.data.width, height: p.data.height, data: p.data.data }, runModel, async (m) => { if (photos[cur] === p) status(m); await tick(); }, prod);
        if (prod !== product) { p.state = 'wait'; p.res = null; continue; }
        const k = ((performance.now() - t0) / 1000).toFixed(1);
        p.state = 'done'; p.msg = p.res.items.length ? `Fet en ${k} s. Toca un bolet per descartar-lo o recuperar-lo.` : 'No he trobat cap barret ben visible.';
      } catch (e) { p.state = 'err'; p.msg = e.message; }
      if (!photos.includes(p)) continue;
      sync(p); storePhoto(p);
      if (photos[cur] === p) select(cur); else renderQueue();
    }
    busy = false;
  }

  function renderQueue() {
    const q = $('queue'); q.hidden = photos.length < 2;
    const left = photos.filter((p) => p.state === 'wait' || p.state === 'run').length;
    $('queueinfo').textContent = `${photos.length} fotos al lot` + (left ? ` · ${left} per analitzar` : '') + '. Toca una foto per revisar-la.';
    $('thumbs').innerHTML = photos.map((p, i) => {
      const n = p.res ? p.res.items.filter((it) => !p.off.has(it.n) && (!p.zone || (it.el.cx >= p.zone[0] && it.el.cx <= p.zone[2] && it.el.cy >= p.zone[1] && it.el.cy <= p.zone[3]))).length : 0;
      const z = p.zone; const tag = p.state === 'done' ? `${n} bolets` : p.state === 'run' ? 'analitzant' : p.state === 'err' ? 'error' : 'a la cua';
      return `<button data-i="${i}" aria-current="${i === cur}"><img src="${p.thumb}" alt=""><span>${i + 1}. ${tag}</span></button>`;
    }).join('');
  }
  $('thumbs').addEventListener('click', (e) => { const b = e.target.closest('button[data-i]'); if (b) select(+b.dataset.i); });

  const inZone = (it) => !zone || (it.el.cx >= zone[0] && it.el.cx <= zone[2] && it.el.cy >= zone[1] && it.el.cy <= zone[3]);
  const active = () => (res ? res.items.filter((it) => !off.has(it.n) && inZone(it)) : []);

  function draw() {
    if (!img) return;
    const cv = $('cv'); cv.width = img.canvas.width; cv.height = img.canvas.height;
    paint(cv.getContext('2d'), { canvas: img.canvas, res, off, zone }, zoneMode);
  }
  // Dibuixa una foto amb les el·lipses i els diàmetres, tal com es veu a l'app
  function paint(g, p, handles) {
    const W = p.canvas.width, H = p.canvas.height, zone = p.zone, off = p.off, res = p.res;
    const inZ = (it) => !zone || (it.el.cx >= zone[0] && it.el.cx <= zone[2] && it.el.cy >= zone[1] && it.el.cy <= zone[3]);
    g.drawImage(p.canvas, 0, 0);
    const lw = Math.max(2, W / 450);
    if (zone) {
      g.fillStyle = 'rgba(0,0,0,.5)';
      g.beginPath(); g.rect(0, 0, W, H); g.rect(zone[0], zone[1], zone[2] - zone[0], zone[3] - zone[1]); g.fill('evenodd');
      g.strokeStyle = '#fff'; g.lineWidth = lw; g.setLineDash([]); g.strokeRect(zone[0], zone[1], zone[2] - zone[0], zone[3] - zone[1]);
      if (handles) {
        const k = W / 40; g.fillStyle = '#fff';
        const mx = (zone[0] + zone[2]) / 2, my = (zone[1] + zone[3]) / 2;
        for (const [x, y] of [[zone[0], zone[1]], [zone[2], zone[1]], [zone[0], zone[3]], [zone[2], zone[3]], [mx, zone[1]], [mx, zone[3]], [zone[0], my], [zone[2], my]]) g.fillRect(x - k / 2, y - k / 2, k, k);
      }
    }
    if (!res) return;
    const R = res.ruler;
    g.strokeStyle = '#1e7fe0'; g.lineWidth = lw * 1.5; g.beginPath(); g.moveTo(...R.ends[0]); g.lineTo(...R.ends[1]); g.stroke();
    g.font = `700 ${Math.round(W / 32)}px Inter, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
    for (const it of res.items) {
      const e = it.el, out = off.has(it.n) || !inZ(it), cls = C.classify(it.mm, C.PRODUCTS[product]?.spec);
      const col = out ? 'rgba(200,200,200,.75)' : cls ? (p.report ? CLS_REP : CLS_COL)[cls] : COLORS[(it.n - 1) % COLORS.length];
      if (out && !handles && p.report) continue;
      g.strokeStyle = col; g.lineWidth = lw; g.setLineDash(out ? [lw * 3, lw * 2] : []);
      g.beginPath(); g.ellipse(e.cx, e.cy, e.maj / 2, e.min / 2, e.ang, 0, 2 * Math.PI); g.stroke();
      if (!out) {
        const dx = Math.cos(e.ang) * e.maj / 2, dy = Math.sin(e.ang) * e.maj / 2;
        g.beginPath(); g.moveTo(e.cx - dx, e.cy - dy); g.lineTo(e.cx + dx, e.cy + dy); g.stroke();
      }
      g.setLineDash([]);
      const label = out ? `#${it.n}` : `#${it.n} ${Math.round(it.mm)}`;
      g.lineWidth = lw * 2.5; g.strokeStyle = 'rgba(0,0,0,.85)'; g.strokeText(label, e.cx, e.cy - e.min * 0.18);
      g.fillStyle = out ? '#ccc' : '#fff'; g.fillText(label, e.cx, e.cy - e.min * 0.18);
    }
    g.textAlign = 'left'; g.textBaseline = 'alphabetic';
  }
  // Foto marcada per a l'informe (sense els bolets descartats), a mida reduïda
  function annotated(id, maxW, maxH) {
    save();
    const p = photos.find((x) => x.id === id); if (!p || !p.res) return null;
    const full = document.createElement('canvas'); full.width = p.canvas.width; full.height = p.canvas.height;
    paint(full.getContext('2d'), { ...p, report: true }, false);
    const k = Math.min(maxW / full.width, maxH / full.height, 1), c = document.createElement('canvas');
    c.width = Math.round(full.width * k); c.height = Math.round(full.height * k);
    const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(full, 0, 0, c.width, c.height);
    return c;
  }


  const fmt = (v) => v.toFixed(0);
  function setProduct(pr) {
    if (pr === product) return;
    product = pr;
    for (const p of photos) { p.state = 'wait'; p.res = null; p.off = new Set(); window.CalibreLots?.removeBox(p.id); PDB.del(p.id); }
    if (cur >= 0) select(cur); else renderQueue();
    pump();
  }
  window.CalibreApp = { annotated, hasPhoto: (id) => photos.some((p) => p.id === id && p.res), setProduct, restorePhotos, forgetPhotos: (lid) => PDB.keepOnly(lid), clear: () => { photos.length = 0; cur = -1; showEmpty(); }, drop: (id) => { const i = photos.findIndex((p) => p.id === id); if (i >= 0) dropAt(i); } };
  function render() {
    const a = active(), st = C.stats(a.map((x) => x.mm));
    $('summary').innerHTML = st ? `(${fmt(st.min)}) ${fmt(st.p10)} – ${fmt(st.mean)} – ${fmt(st.p90)} (${fmt(st.max)}) <small>mm · ${st.n} bolets</small>` : '—';
    if (res) {
      $('list').innerHTML = res.items.map((it) => {
        const out = off.has(it.n) || !inZone(it);
        return `<button data-n="${it.n}" class="${out ? 'off' : ''}" aria-pressed="${!out}" ${inZone(it) ? '' : 'disabled'}>#${it.n} · ${it.mm.toFixed(1)}</button>`;
      }).join('') || '<span class="note" style="margin:0">Cap bolet mesurable.</span>';
      const R = res.ruler;
      $('ref').innerHTML = [
        ['Regle', '38 × 306 mm'],
        ['Escala (llargada)', R.byLen.toFixed(2) + ' px/mm'],
        ['Control amplada', (100 * (R.byWid / R.byLen - 1)).toFixed(1).replace('-0.0', '0.0') + ' %'],
        ['Perspectiva al llarg del regle', (100 * R.persp).toFixed(1) + ' %'],
        ['Trams del regle vàlids', R.valid + ' de ' + R.total],
        ['Tipus de bolet (automàtic)', res.mode === 'blanc' ? 'blanc' : 'marró'],
      ].map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('');
    }
  }

  $('list').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-n]'); if (!b) return;
    toggle(+b.dataset.n);
  });
  function toggle(n) { if (off.has(n)) off.delete(n); else off.add(n); save(); draw(); render(); renderQueue(); }
  $('reset').addEventListener('click', () => { off.clear(); zone = null; save(); draw(); render(); renderQueue(); });

  const toImg = (ev) => {
    const r = $('cv').getBoundingClientRect();
    return [(ev.clientX - r.left) * $('cv').width / r.width, (ev.clientY - r.top) * $('cv').height / r.height];
  };
  // Mode "marcar la caixa": la foto cap sencera a la pantalla i el rectangle es pot ajustar per vores i cantonades
  function setZoneMode(on) {
    zoneMode = on; $('zone').setAttribute('aria-pressed', on);
    $('zonehelp').hidden = !on; $('stage').classList.toggle('fit', on);
    $('stage').style.touchAction = on ? 'none' : 'pan-y';
    if (on) $('zonehelp').scrollIntoView({ block: 'start', behavior: 'smooth' });
    else { save(); render(); renderQueue(); }
    draw();
  }
  $('zone').addEventListener('click', () => setZoneMode(!zoneMode));
  $('zonedone').addEventListener('click', () => setZoneMode(false));
  // quines vores agafa un toc: [esquerra, dalt, dreta, baix]
  function grab(p) {
    if (!zone) return null;
    const r = $('cv').getBoundingClientRect(), tol = 28 * $('cv').width / r.width;
    const inX = p[0] > zone[0] - tol && p[0] < zone[2] + tol, inY = p[1] > zone[1] - tol && p[1] < zone[3] + tol;
    const g = [inY && Math.abs(p[0] - zone[0]) < tol, inX && Math.abs(p[1] - zone[1]) < tol, inY && Math.abs(p[0] - zone[2]) < tol, inX && Math.abs(p[1] - zone[3]) < tol];
    return g.some(Boolean) ? g : null;
  }
  $('cv').addEventListener('pointerdown', (ev) => {
    if (!res) return;
    const p = toImg(ev);
    if (zoneMode) { const g = grab(p); drag = g ? { edges: g } : { start: p }; $('cv').setPointerCapture(ev.pointerId); return; }
    let best = null, bd = 1e9;
    for (const it of res.items) {
      const e = it.el, c = Math.cos(e.ang), s = Math.sin(e.ang), dx = p[0] - e.cx, dy = p[1] - e.cy;
      const xr = dx * c + dy * s, yr = -dx * s + dy * c, r = (xr / (e.maj / 2)) ** 2 + (yr / (e.min / 2)) ** 2;
      if (r < 1.2 && r < bd) { bd = r; best = it; }
    }
    if (best && inZone(best)) toggle(best.n);
  });
  $('cv').addEventListener('pointermove', (ev) => {
    if (!zoneMode || !drag) return;
    const W = $('cv').width, H = $('cv').height, p = toImg(ev).map((v, i) => Math.max(0, Math.min(i ? H : W, v)));
    if (drag.start) zone = [Math.min(drag.start[0], p[0]), Math.min(drag.start[1], p[1]), Math.max(drag.start[0], p[0]), Math.max(drag.start[1], p[1])];
    else {
      const z = zone.slice(), e = drag.edges;
      if (e[0]) z[0] = Math.min(p[0], z[2] - 40); if (e[2]) z[2] = Math.max(p[0], z[0] + 40);
      if (e[1]) z[1] = Math.min(p[1], z[3] - 40); if (e[3]) z[3] = Math.max(p[1], z[1] + 40);
      zone = z;
    }
    draw();
  });
  $('cv').addEventListener('pointerup', () => {
    if (!zoneMode || !drag) return;
    drag = null;
    if (zone && (zone[2] - zone[0] < 40 || zone[3] - zone[1] < 40)) zone = null;
    save(); draw(); render(); renderQueue();
  });

  $('drop').addEventListener('click', () => { if (cur >= 0) dropAt(cur); });

  $('copy').addEventListener('click', async () => {
    const a = active(), st = C.stats(a.map((x) => x.mm)); if (!st) return;
    const lines = [
      `Calibre (${img.name}): (${fmt(st.min)}) ${fmt(st.p10)} - ${fmt(st.mean)} - ${fmt(st.p90)} (${fmt(st.max)}) mm, n=${st.n}`,
      'bolet;diametre_mm', ...a.map((x) => `${x.n};${x.mm.toFixed(1).replace('.', ',')}`),
    ];
    try { await navigator.clipboard.writeText(lines.join('\n')); $('copied').textContent = 'Copiat.'; }
    catch (e) { $('copied').textContent = 'No s\'ha pogut copiar.'; }
    setTimeout(() => ($('copied').textContent = ''), 2500);
  });

  loadModel();
}

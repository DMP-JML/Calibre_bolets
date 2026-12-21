/* Lots: caixes acumulades, mida de mostra i informe (imatge / PDF). */
{
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const nowTime = () => new Date().toTimeString().slice(0, 5);
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const pct = (a, p) => window.Calibre.pct(a, p);
  const fmt0 = (v) => v.toFixed(0);

  // ---------- emmagatzematge: db de l'artifact, o aquest navegador si no n'hi ha ----------
  const Local = {
    k: 'calibre-bolets-lots-v1',
    read() { try { return JSON.parse(localStorage.getItem(this.k)) || { lots: {}, boxes: {} }; } catch (e) { return { lots: {}, boxes: {} }; } },
    write(d) { try { localStorage.setItem(this.k, JSON.stringify(d)); } catch (e) { /* ple */ } },
    async lots() { return Object.values(this.read().lots); },
    async saveLot(l) { const d = this.read(); d.lots[l.id] = { ...l, ts: Date.now() }; this.write(d); },
    async delLot(id) { const d = this.read(); delete d.lots[id]; delete d.boxes[id]; this.write(d); },
    async boxes(id) { return Object.values(this.read().boxes[id] || {}); },
    async saveBox(id, b) { const d = this.read(); (d.boxes[id] ||= {})[b.id] = b; this.write(d); },
    async delBox(id, bid) { const d = this.read(); if (d.boxes[id]) delete d.boxes[id][bid]; this.write(d); },
  };
  const Remote = (db) => ({
    async lots() { const s = await db.collection('lots').get(); return s.docs.map((d) => ({ ...d.data(), id: d.id })); },
    async saveLot(l) { await db.doc('lots/' + l.id).set({ ...l, ts: Date.now() }); },
    async delLot(id) { for (const b of await this.boxes(id)) await db.doc(`lots/${id}/caixes/${b.id}`).delete(); await db.doc('lots/' + id).delete(); },
    async boxes(id) { const s = await db.collection(`lots/${id}/caixes`).get(); return s.docs.map((d) => ({ ...d.data(), id: d.id })); },
    async saveBox(id, b) { await db.doc(`lots/${id}/caixes/${b.id}`).set(b); },
    async delBox(id, bid) { await db.doc(`lots/${id}/caixes/${bid}`).delete(); },
  });
  let store = Local, downloads = null; const standalone = !!window.CALIBRE_STANDALONE;
  let lot = null; const boxes = new Map(); // id -> {id, ts, hora, foto, diam}
  const boxList = () => [...boxes.values()].sort((a, b) => a.ts - b.ts);

  // ---------- estadística ----------
  // Criteri per nombre de bolets: interval del 95 % de la mitjana (2·SD/√n) i dels P10/P90
  // (2·1,71·SD/√n, error estàndard d'un percentil 10/90 en una distribució normal; més estable que comptar
  // posicions quan hi ha pocs bolets). La precisió millora amb √n: el nombre que falta surt de les dades que ja hi ha.
  function lotStats(bx, target) {
    const all = bx.flatMap((b) => b.diam);
    if (!all.length) return null;
    const n = all.length, mean = all.reduce((a, b) => a + b, 0) / n;
    const st = { n, k: bx.length, mean, min: Math.min(...all), max: Math.max(...all), p10: pct(all, 10), p90: pct(all, 90) };
    const tPct = 2 * target, minN = 30;
    st.sd = n > 1 ? Math.sqrt(all.reduce((a, x) => a + (x - mean) ** 2, 0) / (n - 1)) : 0;
    st.ciMean = 2 * st.sd / Math.sqrt(n); st.ciP = 2 * 1.71 * st.sd / Math.sqrt(n);
    st.nNeed = Math.max(minN, Math.ceil((2 * st.sd / target) ** 2), Math.ceil((2 * 1.71 * st.sd / tPct) ** 2));
    st.prec = `mitjana ±${st.ciMean.toFixed(1)} mm · P10 i P90 ±${st.ciP.toFixed(1)} mm`;
    if (st.nNeed <= n) { st.ok = true; st.msg = `Mostra suficient: ${n} bolets (${st.prec}).`; }
    else {
      st.ok = false; const falt = st.nNeed - n, perFoto = n / Math.max(1, bx.filter((b) => b.diam.length).length);
      st.msg = `Calen uns ${falt} bolets més (unes ${Math.ceil(falt / perFoto)} fotos) per tenir la mitjana a ±${target} mm i el P10/P90 a ±${tPct} mm. Ara: ${st.prec}.`;
    }
    return st;
  }

  // ---------- interfície ----------
  const newLot = () => ({ id: uid(), producte: '', lot: '', proveidor: '', creat: today(), obert: true });
  const readMeta = () => { lot.producte = $('f_prod').value.trim(); lot.lot = $('f_lot').value.trim(); lot.proveidor = $('f_prov').value.trim(); };
  const showMeta = () => { const sel = $('f_prod'); if (lot.producte && ![...sel.options].some((o) => o.value === lot.producte)) sel.add(new Option(lot.producte)); sel.value = lot.producte; $('f_lot').value = lot.lot; $('f_prov').value = lot.proveidor; };
  const err = (t, e) => { $('lotmsg').textContent = t + (e ? ' (' + (e.code || e.message) + ')' : ''); };

  // Desa sense bloquejar la interfície, un cop per element i només el darrer canvi
  const pending = new Map(); let saving = false;
  function queueSave(key, fn) { pending.set(key, fn); flush(); }
  async function flush() {
    if (saving) return; saving = true;
    while (pending.size) {
      const [k, fn] = pending.entries().next().value; pending.delete(k);
      try { await fn(); } catch (e) { err('No s\'ha pogut desar', e); }
    }
    saving = false;
  }
  const saveLot = () => { if (lot.obert && !boxes.size && !lot.producte && !lot.lot && !lot.proveidor) return; const l = { ...lot }; queueSave('lot', () => store.saveLot(l)); };

  // Cada foto analitzada és una caixa del lot; l'app ens avisa quan canvia
  function setBox(id, foto, diam) {
    const old = boxes.get(id);
    const b = { id, ts: old?.ts || Date.now(), hora: old?.hora || `${today()} ${nowTime()}`, foto, diam: diam.map((x) => Math.round(x * 10) / 10) };
    if (old && old.diam.join() === b.diam.join()) return;
    boxes.set(id, b); const lid = lot.id;
    if (!old) saveLot();
    queueSave('b' + id, () => store.saveBox(lid, b));
    renderLot();
  }
  function removeBox(id) {
    if (!boxes.has(id)) return;
    boxes.delete(id); const lid = lot.id;
    queueSave('b' + id, () => store.delBox(lid, id));
    renderLot();
  }

  function renderLot() {
    const bl = boxList(), target = +$('target').value || 1, st = lotStats(bl, target);
    $('boxes').innerHTML = bl.length ? bl.map((b, i) => {
      const m = b.diam.length ? b.diam.reduce((a, c) => a + c, 0) / b.diam.length : 0;
      return `<tr><td>Caixa ${i + 1}<br><span class="note">${esc(b.foto)} · ${esc(b.hora)}</span></td><td>${b.diam.length}</td><td>${b.diam.length ? m.toFixed(1) : '—'}</td><td><button class="mini" data-del="${esc(b.id)}" aria-label="Treure la caixa ${i + 1}">Treure</button></td></tr>`;
    }).join('') : '<tr><td colspan="4" class="note">Encara no hi ha caixes. Puja fotos: cada foto analitzada compta com una caixa.</td></tr>';
    if (!st) {
      $('lotsum').textContent = '—'; $('lotrep').textContent = ''; $('lotrep').className = 'rep';
      $('kv').innerHTML = ''; $('hist').innerHTML = ''; $('histx').innerHTML = '';
    } else {
      $('lotsum').innerHTML = `(${fmt0(st.min)}) ${fmt0(st.p10)} – ${fmt0(st.mean)} – ${fmt0(st.p90)} (${fmt0(st.max)}) <small>mm · ${st.n} bolets · ${st.k} ${st.k === 1 ? 'caixa' : 'caixes'}</small>`;
      $('lotrep').textContent = st.msg; $('lotrep').className = 'rep ' + (st.ok ? 'ok' : 'warn');
      $('kv').innerHTML = [['Mín', st.min], ['P10', st.p10], ['Mitjana', st.mean], ['P90', st.p90], ['Màx', st.max]]
        .map(([k, v]) => `<div><b>${v.toFixed(1)}</b><span>${k}</span></div>`).join('');
      const all = bl.flatMap((b) => b.diam), lo = Math.floor(st.min / 2) * 2, hi = Math.ceil((st.max + 0.001) / 2) * 2, bins = [];
      for (let b = lo; b < hi; b += 2) bins.push({ b, n: all.filter((x) => x >= b && x < b + 2).length });
      const mx = Math.max(...bins.map((x) => x.n));
      $('hist').innerHTML = bins.map((x) => `<div title="${x.b}–${x.b + 2} mm: ${x.n}">${x.n || ''}<i style="height:${(x.n / mx) * 85}%"></i></div>`).join('');
      const every = bins.length > 12 ? 2 : 1;
      $('histx').innerHTML = bins.map((x, i) => `<span>${i % every ? '' : x.b}</span>`).join('');
    }
    ['share', 'exppng', 'exppdf', 'copylot'].forEach((i) => ($(i).disabled = !st));
  }
  window.CalibreLots = { product: () => lot?.producte || '', setBox, removeBox, reportCanvas: () => reportCanvas(), reportPages: () => reportPages() };

  ['f_lot', 'f_prov'].forEach((k) => $(k).addEventListener('input', () => { readMeta(); saveLot(); }));
  $('f_prod').addEventListener('change', () => { readMeta(); saveLot(); window.CalibreApp?.setProduct(lot.producte); });
  $('newlot').addEventListener('click', () => { $('confirm').hidden = false; });
  $('cancel').addEventListener('click', () => { $('confirm').hidden = true; });
  $('dodel').addEventListener('click', () => {
    $('confirm').hidden = true;
    lot.obert = false; saveLot();
    lot = newLot(); boxes.clear(); showMeta(); saveLot();
    window.CalibreApp?.clear();
    $('lotmsg').textContent = 'Lot nou. L\'anterior queda desat.';
    renderLot(); $('f_prod').focus();
  });
  $('boxes').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-del]'); if (!b) return;
    const id = b.dataset.del; removeBox(id); window.CalibreApp?.drop(id);
  });
  $('target').addEventListener('input', renderLot);

  // Recupera el darrer lot obert (si es tanca l'app a mitja feina)
  async function restore() {
    let ls = []; try { ls = await store.lots(); } catch (e) { err('No puc llegir els lots', e); }
    const open = ls.filter((l) => l.obert !== false).sort((a, b) => (b.ts || 0) - (a.ts || 0))[0];
    if (!open || open.id === lot?.id) return;
    let nb = 0; try { nb = (await store.boxes(open.id)).length; } catch (e) { /* res */ }
    if (!nb && !open.producte && !open.lot && !open.proveidor) return;
    // No el carreguem sense avisar: les fotos no es guarden, només els resultats
    pendingLot = open;
    $('resumetxt').textContent = `Tens un lot sense acabar del ${open.creat}: ${[open.producte, open.lot && 'lot ' + open.lot, open.proveidor].filter(Boolean).join(' · ') || 'sense nom'}, ${nb} ${nb === 1 ? 'caixa' : 'caixes'}. Les fotos no es guarden, només els resultats. Vols continuar-lo?`;
    $('resume').hidden = false;
  }
  let pendingLot = null;
  $('resumeyes').addEventListener('click', () => { $('resume').hidden = true; if (pendingLot) resumeLot(pendingLot); pendingLot = null; });
  $('resumeno').addEventListener('click', () => {
    $('resume').hidden = true; if (!pendingLot) return;
    const l = { ...pendingLot, obert: false }; pendingLot = null;
    queueSave('old' + l.id, () => store.saveLot(l));
  });
  async function resumeLot(open) {
    const had = boxList();
    lot = { ...open }; readMetaIfEmpty();
    try { for (const b of await store.boxes(lot.id)) if (!boxes.has(b.id)) boxes.set(b.id, b); } catch (e) { err('No puc llegir les caixes', e); }
    for (const b of had) { const lid = lot.id; queueSave('b' + b.id, () => store.saveBox(lid, b)); }
    showMeta(); renderLot(); window.CalibreApp?.setProduct(lot.producte);
    $('lotmsg').textContent = `Continues el lot. Les ${boxes.size - had.length} caixes d'abans compten als resultats, però no tenen foto.`;
  }
  function readMetaIfEmpty() { // si ja s'havia escrit alguna cosa abans de recuperar, mana el que hi ha escrit
    const typed = { producte: $('f_prod').value.trim(), lot: $('f_lot').value.trim(), proveidor: $('f_prov').value.trim() };
    for (const k in typed) if (typed[k]) lot[k] = typed[k];
  }

  // ---------- informe ----------
  function reportPage1() {
    const boxes = boxList(), target = +$('target').value || 1, st = lotStats(boxes, target);
    const W = 1240, H = 1754, c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d'), F = (w, s) => `${w} ${s}px Inter, Arial, sans-serif`;
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
    g.fillStyle = '#1c1d20'; g.fillRect(0, 0, W, 170);
    g.fillStyle = '#fff'; g.font = F(700, 54); g.fillText('Informe de calibre', 70, 100);
    g.fillStyle = '#c8bfb3'; g.font = F(500, 24); g.fillText(`Generat el ${today()} a les ${nowTime()}`, 70, 142);
    const meta = [['Producte', lot.producte || '—'], ['Lot', lot.lot || '—'], ['Proveïdor', lot.proveidor || '—'], ['Data del lot', lot.creat]];
    meta.forEach(([k, v], i) => {
      const x = 70 + (i % 2) * 560, y = 230 + Math.floor(i / 2) * 64;
      g.fillStyle = '#6b6259'; g.font = F(500, 22); g.fillText(k, x, y);
      g.fillStyle = '#1d1a16'; g.font = F(700, 30); g.fillText(String(v).slice(0, 34), x, y + 34);
    });
    g.fillStyle = '#6b6259'; g.font = F(500, 24); g.fillText('Calibre del lot, diàmetre màxim del barret (mm): (mín) P10 – mitjana – P90 (màx)', 70, 410);
    g.fillStyle = '#1d1a16'; g.font = F(700, 76);
    g.fillText(`(${fmt0(st.min)}) ${fmt0(st.p10)} – ${fmt0(st.mean)} – ${fmt0(st.p90)} (${fmt0(st.max)})`, 70, 500);
    g.font = F(500, 26); g.fillStyle = '#6b6259'; g.fillText(`${st.n} bolets mesurats en ${st.k} ${st.k === 1 ? "caixa" : "caixes"}`, 70, 545);
    const kv = [['Mín', st.min], ['P10', st.p10], ['Mitjana', st.mean], ['P90', st.p90], ['Màx', st.max]];
    kv.forEach(([k, v], i) => {
      const x = 70 + i * 222; g.fillStyle = '#f4f1ec'; g.fillRect(x, 580, 206, 110);
      g.fillStyle = '#1d1a16'; g.font = F(700, 42); g.textAlign = 'center'; g.fillText(v.toFixed(1), x + 103, 640);
      g.fillStyle = '#6b6259'; g.font = F(500, 22); g.fillText(k, x + 103, 674); g.textAlign = 'left';
    });
    // precisió (informativa, sense avisos)
    g.fillStyle = '#6b6259'; g.font = F(500, 24);
    g.fillText(`Precisió estimada (95 %): ${st.prec}`, 70, 750);
    // histograma
    const all = boxes.flatMap((b) => b.diam), lo = Math.floor(st.min / 2) * 2, hi = Math.ceil((st.max + 0.001) / 2) * 2, bins = [];
    for (let b = lo; b < hi; b += 2) bins.push({ b, n: all.filter((x) => x >= b && x < b + 2).length });
    const mx = Math.max(...bins.map((x) => x.n)), X0 = 130, X1 = W - 70, Y0 = 860, Y1 = 1220, bw = (X1 - X0) / bins.length;
    g.fillStyle = '#1d1a16'; g.font = F(700, 30); g.fillText('Distribució de calibres', 70, 840);
    g.strokeStyle = '#e2dbd1'; g.lineWidth = 2; g.font = F(500, 20); g.fillStyle = '#6b6259';
    const step = Math.max(1, Math.ceil(mx / 5));
    for (let v = 0; v <= mx; v += step) { const y = Y1 - (v / mx) * (Y1 - Y0); g.beginPath(); g.moveTo(X0, y); g.lineTo(X1, y); g.stroke(); g.textAlign = 'right'; g.fillText(v, X0 - 12, y + 7); }
    g.textAlign = 'center';
    bins.forEach((x, i) => {
      const h = (x.n / mx) * (Y1 - Y0), bx = X0 + i * bw + 2;
      g.fillStyle = '#b8875c'; g.fillRect(bx, Y1 - h, bw - 4, h);
      g.fillStyle = '#1d1a16'; if (x.n) g.fillText(x.n, bx + bw / 2 - 2, Y1 - h - 10);
      g.fillStyle = '#6b6259'; if (bins.length <= 16 || i % 2 === 0) g.fillText(x.b, X0 + i * bw, Y1 + 30);
    });
    g.fillText(hi, X1, Y1 + 30);
    g.fillText('Diàmetre (mm)', (X0 + X1) / 2, Y1 + 64);
    g.save(); g.translate(86, (Y0 + Y1) / 2); g.rotate(-Math.PI / 2); g.fillText('Freqüència (nre. bolets)', 0, 0); g.restore();
    g.textAlign = 'left';
    // taula de caixes
    let y = 1340; g.fillStyle = '#1d1a16'; g.font = F(700, 30); g.fillText('Caixes', 70, y - 20);
    const cols = [70, 300, 470, 640, 810, 980];
    g.font = F(600, 22); g.fillStyle = '#6b6259';
    ['Caixa', 'Bolets', 'Mín', 'P10', 'Mitjana', 'P90'].forEach((t, i) => g.fillText(t, cols[i], y + 16));
    y += 30;
    const rows = boxes.slice(0, 10);
    rows.forEach((b, i) => {
      const d = b.diam, m = d.reduce((a, c) => a + c, 0) / d.length;
      g.strokeStyle = '#e2dbd1'; g.beginPath(); g.moveTo(70, y); g.lineTo(W - 70, y); g.stroke();
      g.fillStyle = '#1d1a16'; g.font = F(500, 24);
      [`Caixa ${i + 1}`, d.length, Math.min(...d).toFixed(1), pct(d, 10).toFixed(1), m.toFixed(1), pct(d, 90).toFixed(1)].forEach((t, j) => g.fillText(String(t), cols[j], y + 30));
      y += 40;
    });
    if (boxes.length > rows.length) { g.fillStyle = '#6b6259'; g.fillText(`… i ${boxes.length - rows.length} caixes més`, 70, y + 30); }
    g.fillStyle = '#6b6259'; g.font = F(500, 19);
    wrap(g, 'Mètode: foto zenital amb regle de referència (38 × 306 mm) sobre els bolets; segmentació automàtica i diàmetre = eix major de l\'el·lipse ajustada a cada barret ben visible; barrets tapats o inclinats descartats automàticament o a mà. Error típic ±3 mm per bolet.', 70, H - 90, W - 140, 26);
    return c;
  }
  // Pàgina 2: foto de la caixa amb la mitjana més semblant a la del lot, i la resta de fotos en petit
  function reportPage2() {
    const bl = boxList(), st = lotStats(bl, 1);
    const withImg = bl.map((b, i) => ({ b, i, m: b.diam.reduce((a, c) => a + c, 0) / (b.diam.length || 1) })).filter((x) => x.b.diam.length && window.CalibreApp?.hasPhoto(x.b.id));
    if (!st || !withImg.length) return null;
    const best = withImg.reduce((a, x) => (Math.abs(x.m - st.mean) < Math.abs(a.m - st.mean) ? x : a));
    const W = 1240, H = 1754, c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d'), F = (w, sz) => `${w} ${sz}px Inter, Arial, sans-serif`;
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
    g.fillStyle = '#1c1d20'; g.fillRect(0, 0, W, 110);
    g.fillStyle = '#fff'; g.font = F(700, 40); g.fillText('Fotos del lot', 70, 70);
    g.fillStyle = '#c8bfb3'; g.font = F(500, 22); g.textAlign = 'right'; g.fillText([lot.producte, lot.lot && 'Lot ' + lot.lot].filter(Boolean).join(' · '), W - 70, 68); g.textAlign = 'left';
    const others = withImg.filter((x) => x !== best).slice(0, 8);
    const mainH = others.length ? 1080 : 1450;
    const big = window.CalibreApp.annotated(best.b.id, W - 140, mainH);
    g.fillStyle = '#1d1a16'; g.font = F(700, 28);
    g.fillText(`Caixa ${best.i + 1}: la més semblant a la mitjana del lot (${best.m.toFixed(1)} mm, ${best.b.diam.length} bolets)`, 70, 160);
    g.drawImage(big, (W - big.width) / 2, 185);
    let y = 185 + big.height + 50;
    if (others.length) {
      g.fillStyle = '#1d1a16'; g.font = F(700, 26); g.fillText('Altres caixes', 70, y); y += 20;
      const n = others.length, cols = Math.min(n, 4), cw = (W - 140 - (cols - 1) * 16) / cols, rows = Math.ceil(n / cols);
      const ch = Math.min((H - y - 60) / rows - 34, cw * 1.8);
      others.forEach((x, k) => {
        const im = window.CalibreApp.annotated(x.b.id, cw, ch), cx = 70 + (k % cols) * (cw + 16), cy = y + Math.floor(k / cols) * (ch + 34);
        g.drawImage(im, cx + (cw - im.width) / 2, cy);
        g.fillStyle = '#6b6259'; g.font = F(500, 20); g.textAlign = 'center';
        g.fillText(`Caixa ${x.i + 1} · ${x.m.toFixed(1)} mm`, cx + cw / 2, cy + im.height + 24); g.textAlign = 'left';
      });
      if (withImg.length - 1 > others.length) { g.fillStyle = '#6b6259'; g.font = F(500, 20); g.fillText(`… i ${withImg.length - 1 - others.length} fotos més`, 70, H - 30); }
    }
    return c;
  }
  const reportPages = () => [reportPage1(), reportPage2()].filter(Boolean);
  function reportCanvas() { // les pàgines una sota l'altra (per a l'informe en imatge)
    const ps = reportPages(); if (ps.length === 1) return ps[0];
    const c = document.createElement('canvas'); c.width = ps[0].width; c.height = ps.reduce((a, p) => a + p.height, 0);
    const g = c.getContext('2d'); let y = 0; for (const p of ps) { g.drawImage(p, 0, y); y += p.height; }
    return c;
  }
  function wrap(g, text, x, y, w, lh) {
    const words = text.split(' '); let line = '';
    for (const wd of words) { const t = line ? line + ' ' + wd : wd; if (g.measureText(t).width > w && line) { g.fillText(line, x, y); y += lh; line = wd; } else line = t; }
    if (line) g.fillText(line, x, y);
  }
  const fileBase = () => ['calibre', lot.producte, lot.lot, today()].filter(Boolean).join('_').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w\-]+/g, '_');
  async function save(filename, data) {
    if (!downloads) { // fora de Claude (versió independent): descàrrega normal del navegador
      if (window.claude?.use && !standalone) { $('lotmsg').textContent = 'Aquí no es poden desar fitxers. Obre l\'eina a claude.ai.'; return; }
      const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data])), a = document.createElement('a');
      a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000); $('lotmsg').textContent = 'Informe desat a Descàrregues.'; return;
    }
    try { await downloads.save({ filename, data }); $('lotmsg').textContent = 'Informe desat.'; }
    catch (e) { $('lotmsg').textContent = e.code === 'declined' ? 'Descàrrega cancel·lada.' : 'No s\'ha pogut desar (' + (e.code || e.message) + ').'; }
  }
  $('exppng').addEventListener('click', () => {
    reportCanvas().toBlob((b) => save(fileBase() + '.png', b), 'image/png');
  });
  let jspdf = null;
  const loadPdf = () => jspdf || (jspdf = new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = window.JSPDF_SRC || 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';
    s.onload = () => res(window.jspdf.jsPDF); s.onerror = () => { jspdf = null; rej(new Error('no puc carregar el generador de PDF')); }; document.head.appendChild(s);
  }));
  async function pdfBlob() {
    const JsPDF = await loadPdf(), ps = reportPages();
    const pdf = new JsPDF({ unit: 'mm', format: 'a4' });
    ps.forEach((c, i) => { if (i) pdf.addPage(); pdf.addImage(c.toDataURL('image/jpeg', 0.9), 'JPEG', 0, 0, 210, 297); });
    return pdf.output('blob');
  }
  $('exppdf').addEventListener('click', async () => {
    try { $('lotmsg').textContent = 'Preparant el PDF…'; await save(fileBase() + '.pdf', await pdfBlob()); }
    catch (e) { $('lotmsg').textContent = 'Error fent el PDF: ' + e.message; }
  });
  // Compartir (WhatsApp, correu…) amb el menú del mòbil, si el visor ho permet; si no, es desa
  const canShareFiles = (() => { try { return !!navigator.canShare && navigator.canShare({ files: [new File(['x'], 'x.pdf', { type: 'application/pdf' })] }); } catch (e) { return false; } })();
  $('share').hidden = !canShareFiles;
  $('share').addEventListener('click', async () => {
    let file;
    try { $('lotmsg').textContent = 'Preparant l\'informe…'; file = new File([await pdfBlob()], fileBase() + '.pdf', { type: 'application/pdf' }); }
    catch (e) { $('lotmsg').textContent = 'Error fent el PDF: ' + e.message; return; }
    try {
      await navigator.share({ files: [file], title: 'Informe de calibre', text: `Calibre ${lot.producte || ''} lot ${lot.lot || ''}`.trim() });
      $('lotmsg').textContent = 'Informe compartit.';
    } catch (e) {
      if (e.name === 'AbortError') { $('lotmsg').textContent = ''; return; }
      $('share').hidden = true; // aquest visor no deixa compartir: no ho tornem a oferir
      $('lotmsg').textContent = 'Aquí no es pot compartir directament; el deso com a PDF.';
      await save(file.name, file);
    }
  });
  $('copylot').addEventListener('click', async () => {
    const boxes = boxList(), st = lotStats(boxes, +$('target').value || 1); if (!st) return;
    const t = [`Producte: ${lot.producte}`, `Lot: ${lot.lot}`, `Proveïdor: ${lot.proveidor}`,
      `Calibre: (${fmt0(st.min)}) ${fmt0(st.p10)} - ${fmt0(st.mean)} - ${fmt0(st.p90)} (${fmt0(st.max)}) mm, ${st.n} bolets, ${st.k} caixes`, st.msg,
      'caixa;bolet;diametre_mm', ...boxes.flatMap((b, i) => b.diam.map((d, j) => `${i + 1};${j + 1};${String(d).replace('.', ',')}`))].join('\n');
    try { await navigator.clipboard.writeText(t); $('lotmsg').textContent = 'Copiat.'; } catch (e) { $('lotmsg').textContent = 'No s\'ha pogut copiar.'; }
  });

  // ---------- arrencada ----------
  lot = newLot(); renderLot();
  restore();
  (async () => {
    const use = window.claude?.use;
    if (!use) { $('where').textContent = 'Les dades es desen en aquest navegador.'; return; }
    const timer = new Promise((r) => setTimeout(() => r(null), 10000));
    const [db, dl] = await Promise.all([Promise.race([use('db'), timer]).catch(() => null), Promise.race([use('downloads'), timer]).catch(() => null)]);
    downloads = dl;
    if (db) {
      store = Remote(db);
      $('where').textContent = 'Les dades del lot es desen al teu compte i les veus des de qualsevol dispositiu.';
      const before = lot.id; await restore();
      if (lot.id === before) { saveLot(); for (const b of boxList()) { const lid = lot.id; queueSave('b' + b.id, () => store.saveBox(lid, b)); } }
    } else $('where').textContent = 'Les dades es desen en aquest navegador.';
  })();
}

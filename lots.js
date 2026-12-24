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
  const specOf = (p) => window.Calibre?.PRODUCTS?.[p]?.spec || null;
  // Veredicte per % de bolets fora del rang del producte: fins al 10 % OK (tolerància), fins al 20 % avís, més no OK
  // Repartiment dels bolets respecte del rang: dins, dubtosos (a ±MARGIN mm d'un límit) i fora. Sense veredicte.
  const cls = (d, spec) => window.Calibre.classify(d, spec);
  function verdict(all, spec) {
    if (!spec || !all.length) return null;
    const n = all.length, c = all.map((d) => cls(d, spec)), f = (k) => c.filter((x) => x === k).length / n;
    const isOut = (k) => k === 'out' || k === 'dout';
    const below = all.filter((d, i) => isOut(c[i]) && d < spec[0]).length / n, out = f('out') + f('dout');
    const pc = (v) => Math.round(v * 100) + ' %';
    return { spec, sin: f('in'), din: f('din'), dout: f('dout'), sout: f('out'), inn: 1 - out, out, below, above: out - below,
      text: `Rang ${spec[0]}–${spec[1]} mm: ${pc(1 - out)} dins (${pc(f('din'))} dubtosos), ${pc(out)} fora (${pc(f('dout'))} dubtosos; ${pc(below)} per sota, ${pc(out - below)} per sobre). Dubtós = a ±${window.Calibre.MARGIN} mm d'un límit.` };
  }
  function lotStats(bx, target) {
    const all = bx.flatMap((b) => b.diam);
    if (!all.length) return null;
    const n = all.length, mean = all.reduce((a, b) => a + b, 0) / n;
    const st = { n, k: bx.length, mean, min: Math.min(...all), max: Math.max(...all), p10: pct(all, 10), p90: pct(all, 90) };
    const tPct = 2 * target, minN = 30;
    st.sd = n > 1 ? Math.sqrt(all.reduce((a, x) => a + (x - mean) ** 2, 0) / (n - 1)) : 0;
    st.ciMean = 2 * st.sd / Math.sqrt(n); st.ciP = 2 * 1.71 * st.sd / Math.sqrt(n);
    st.nNeed = Math.max(minN, Math.ceil((2 * st.sd / target) ** 2), Math.ceil((2 * 1.71 * st.sd / tPct) ** 2));
    st.ver = verdict(all, specOf(lot?.producte));
    st.prec = `mitjana ±${st.ciMean.toFixed(1)} mm · P10 i P90 ±${st.ciP.toFixed(1)} mm`;
    if (st.nNeed <= n) { st.ok = true; st.msg = `Mostra suficient: ${n} bolets (${st.prec}).`; }
    else {
      st.ok = false; const falt = st.nNeed - n, perFoto = n / Math.max(1, bx.filter((b) => b.diam.length).length);
      st.msg = `Calen uns ${falt} bolets més (${Math.ceil(falt / perFoto) === 1 ? 'una foto' : 'unes ' + Math.ceil(falt / perFoto) + ' fotos'}) per tenir la mitjana a ±${target} mm i el P10/P90 a ±${tPct} mm. Ara: ${st.prec}.`;
    }
    return st;
  }

  // ---------- interfície ----------
  const newLot = () => ({ id: uid(), producte: '', lot: '', proveidor: '', creat: today(), entrada: '', obert: true });
  const readMeta = () => { lot.producte = $('f_prod').value.trim(); lot.lot = $('f_lot').value.trim(); lot.proveidor = $('f_prov').value.trim(); lot.entrada = $('f_date').value; };
  const showMeta = () => { const sel = $('f_prod'); if (lot.producte && ![...sel.options].some((o) => o.value === lot.producte)) sel.add(new Option(lot.producte)); sel.value = lot.producte; $('f_lot').value = lot.lot; $('f_prov').value = lot.proveidor; $('f_date').value = lot.entrada || ''; };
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
    const bl = boxList(), target = +$('target').value || 3, st = lotStats(bl, target);
    $('boxes').innerHTML = bl.length ? bl.map((b, i) => {
      const m = b.diam.length ? b.diam.reduce((a, c) => a + c, 0) / b.diam.length : 0;
      const vb = verdict(b.diam, specOf(lot?.producte));
      return `<tr><td>Caixa ${i + 1}<br><span class="note">${esc(b.foto)} · ${esc(b.hora)}</span></td><td>${b.diam.length}</td><td>${b.diam.length ? m.toFixed(1) : '—'}</td><td class="vb out">${vb ? Math.round(vb.out * 100) + ' %' : '—'}</td><td><button class="mini" data-del="${esc(b.id)}" aria-label="Treure la caixa ${i + 1}">Treure</button></td></tr>`;
    }).join('') : '<tr><td colspan="5" class="note">Encara no hi ha caixes. Puja fotos: cada foto analitzada compta com una caixa.</td></tr>';
    if (!st) {
      $('lotsum').textContent = '—'; $('lotrep').textContent = ''; $('lotrep').className = 'rep'; $('verdict').textContent = ''; $('verdict').className = 'verdict';
      $('hist').innerHTML = ''; $('histx').innerHTML = '';
    } else {
      $('lotsum').innerHTML = `(${fmt0(st.min)}) ${fmt0(st.p10)} – ${fmt0(st.mean)} – ${fmt0(st.p90)} (${fmt0(st.max)}) <small>mm · ${st.n} bolets · ${st.k} ${st.k === 1 ? 'caixa' : 'caixes'}</small>`;
      $('lotrep').textContent = st.msg; $('lotrep').className = 'rep ' + (st.ok ? 'ok' : 'warn');
      const v = st.ver, pc = (x) => Math.round(x * 100) + ' %';
      if (v) {
        $('verdict').innerHTML = `<div class="vhead"><span class="vin">${pc(v.inn)} dins</span><span class="vout">${pc(v.out)} fora</span></div>`
          + `<div class="vbar"><span class="vseg"><i class="g" style="width:${v.sin * 100}%"></i><i class="lg" style="width:${v.din * 100}%"></i><i class="lr" style="width:${v.dout * 100}%"></i><i class="r" style="width:${v.sout * 100}%"></i></span><span class="vth" style="left:90%"><b>Tolerància 10 %</b></span></div>`
          + `<p class="vdet">Rang ${v.spec[0]}–${v.spec[1]} mm. Colors clars: dubtosos, a ±${window.Calibre.MARGIN} mm d'un límit (error possible de l'eina): ${pc(v.din)} dins i ${pc(v.dout)} fora. Fora: ${pc(v.below)} per sota, ${pc(v.above)} per sobre.</p>`;
      } else $('verdict').textContent = lot.producte ? 'Aquest producte no té rang definit.' : 'Tria el producte per veure si compleix el calibre.';
      $('verdict').className = 'verdict ' + (v ? 'neutral' : 'none');
      const all = bl.flatMap((b) => b.diam), sp = st.ver?.spec, bins = [];
      const lo = Math.floor(Math.min(st.min, sp ? sp[0] : 1e9) / 2) * 2, hi = Math.ceil((Math.max(st.max, sp ? sp[1] : 0) + 0.001) / 2) * 2;
      for (let b = lo; b < hi; b += 2) bins.push({ b, n: all.filter((x) => x >= b && x < b + 2).length, out: sp && (b + 2 <= sp[0] || b >= sp[1]) });
      const mx = Math.max(...bins.map((x) => x.n));
      $('hist').innerHTML = bins.map((x) => `<div title="${x.b}–${x.b + 2} mm: ${x.n}${x.out ? ' (fora de rang)' : ''}">${x.n || ''}<i class="${x.out ? 'out' : ''}" style="height:${(x.n / mx) * 85}%"></i></div>`).join('');
      const every = bins.length > 12 ? 2 : 1;
      $('histx').innerHTML = bins.map((x, i) => `<span>${i % every ? '' : x.b}</span>`).join('');
    }
    ['share', 'exppng', 'exppdf', 'copylot'].forEach((i) => ($(i).disabled = !st));
  }
  window.CalibreLots = { lotId: () => lot?.id || '', product: () => lot?.producte || '', setBox, removeBox, reportCanvas: () => reportCanvas(), reportPages: () => reportPages() };

  ['f_lot', 'f_prov', 'f_date'].forEach((k) => $(k).addEventListener('input', () => { readMeta(); saveLot(); }));
  ['focus', 'click'].forEach((ev) => $('f_date').addEventListener(ev, () => { if (!$('f_date').value) { $('f_date').value = today(); readMeta(); saveLot(); } }));
  $('f_prod').addEventListener('change', () => { readMeta(); saveLot(); window.CalibreApp?.setProduct(lot.producte); });
  $('newlot').addEventListener('click', () => { $('confirm').hidden = false; });
  $('cancel').addEventListener('click', () => { $('confirm').hidden = true; });
  $('dodel').addEventListener('click', () => {
    $('confirm').hidden = true;
    lot.obert = false; saveLot();
    lot = newLot(); boxes.clear(); showMeta(); saveLot();
    window.CalibreApp?.clear(); window.CalibreApp?.forgetPhotos(lot.id);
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
    $('resumetxt').textContent = `Tens un lot sense acabar del ${open.creat}: ${[open.producte, open.lot && 'lot ' + open.lot, open.proveidor].filter(Boolean).join(' · ') || 'sense nom'}, ${nb} ${nb === 1 ? 'caixa' : 'caixes'}. Vols continuar-lo?`;
    $('resume').hidden = false;
  }
  let pendingLot = null;
  $('resumeyes').addEventListener('click', () => { $('resume').hidden = true; if (pendingLot) resumeLot(pendingLot); pendingLot = null; });
  $('resumeno').addEventListener('click', () => {
    $('resume').hidden = true; if (!pendingLot) return;
    const l = { ...pendingLot, obert: false }; pendingLot = null;
    queueSave('old' + l.id, () => store.saveLot(l)); window.CalibreApp?.forgetPhotos(lot?.id || '');
  });
  async function resumeLot(open) {
    const had = boxList();
    lot = { ...open }; readMetaIfEmpty();
    try { for (const b of await store.boxes(lot.id)) if (!boxes.has(b.id)) boxes.set(b.id, b); } catch (e) { err('No puc llegir les caixes', e); }
    for (const b of had) { const lid = lot.id; queueSave('b' + b.id, () => store.saveBox(lid, b)); }
    showMeta(); renderLot(); window.CalibreApp?.setProduct(lot.producte);
    let nf = 0; try { nf = await window.CalibreApp?.restorePhotos(lot.id) || 0; } catch (e) { nf = 0; }
    const old = boxes.size - had.length, sense = Math.max(0, old - nf);
    $('lotmsg').textContent = `Continues el lot amb ${old} ${old === 1 ? 'caixa' : 'caixes'} d'abans` + (sense ? ` (${sense} sense foto: compten als resultats però no surten a la pàgina de fotos).` : '.');
  }
  function readMetaIfEmpty() { // si ja s'havia escrit alguna cosa abans de recuperar, mana el que hi ha escrit
    const typed = { producte: $('f_prod').value.trim(), lot: $('f_lot').value.trim(), proveidor: $('f_prov').value.trim() };
    for (const k in typed) if (typed[k]) lot[k] = typed[k];
  }

  // ---------- informe ----------
  // ---------- textos de l'informe (CAT / ES / EN) ----------
  const T = {
    ca: {
      title: 'Informe de calibre', gen: (d, t) => `Generat el ${d} a les ${t}`, prod: 'Producte', lot: 'Lot DMP', prov: 'Proveïdor', date: "Data d'entrada",
      cal: 'Calibre del lot, diàmetre màxim del barret (mm): (mín) P10 – mitjana – P90 (màx)',
      meas: (n, k) => `${n} bolets mesurats en ${k} ${k === 1 ? 'caixa' : 'caixes'}`,
      lab: { ok: 'OK', warn: 'AVÍS', bad: 'NO OK' }, inr: 'dins de rang', outr: 'fora de rang', doubt: 'dubtosos', doubtNote: (m) => `Dubtosos: a ±${m} mm d'un límit, dins de l'error possible de l'eina.`, range: 'Rang', below: 'per sota', above: 'per sobre', tol: 'Tolerància 10 %',
      prec: (m, p) => `Precisió estimada (95 %): mitjana ±${m} mm · P10 i P90 ±${p} mm`,
      dist: 'Distribució de calibres', diam: 'Diàmetre (mm)', freq: 'Freqüència (nre. bolets)',
      boxes: 'Caixes', box: 'Caixa', cols: ['Caixa', 'Bolets', 'Mín', 'P10', 'Mitjana', 'P90', 'Fora de rang'], more: (n) => `… i ${n} caixes més`,
      method: "Mètode: foto zenital amb regle de referència (38 × 306 mm) sobre els bolets; segmentació automàtica i diàmetre = eix major de l'el·lipse ajustada a cada barret ben visible; barrets tapats o inclinats descartats automàticament o a mà. Error típic ±3 mm per bolet.",
      photos: 'Fotos del lot', best: (i, m, n) => `Caixa ${i}: la més semblant a la mitjana del lot (${m} mm, ${n} bolets)`, others: 'Altres caixes', morePh: (n) => `… i ${n} fotos més`,
      products: {},
    },
    es: {
      title: 'Informe de calibre', gen: (d, t) => `Generado el ${d} a las ${t}`, prod: 'Producto', lot: 'Lote DMP', prov: 'Proveedor', date: 'Fecha de entrada',
      cal: 'Calibre del lote, diámetro máximo del sombrero (mm): (mín) P10 – media – P90 (máx)',
      meas: (n, k) => `${n} setas medidas en ${k} ${k === 1 ? 'caja' : 'cajas'}`,
      lab: { ok: 'OK', warn: 'AVISO', bad: 'NO OK' }, inr: 'dentro de rango', outr: 'fuera de rango', doubt: 'dudosas', doubtNote: (m) => `Dudosas: a ±${m} mm de un límite, dentro del error posible de la herramienta.`, range: 'Rango', below: 'por debajo', above: 'por encima', tol: 'Tolerancia 10 %',
      prec: (m, p) => `Precisión estimada (95 %): media ±${m} mm · P10 y P90 ±${p} mm`,
      dist: 'Distribución de calibres', diam: 'Diámetro (mm)', freq: 'Frecuencia (n.º de setas)',
      boxes: 'Cajas', box: 'Caja', cols: ['Caja', 'Setas', 'Mín', 'P10', 'Media', 'P90', 'Fuera de rango'], more: (n) => `… y ${n} cajas más`,
      method: 'Método: foto cenital con regla de referencia (38 × 306 mm) sobre las setas; segmentación automática y diámetro = eje mayor de la elipse ajustada a cada sombrero bien visible; sombreros tapados o inclinados descartados automáticamente o a mano. Error típico ±3 mm por seta.',
      photos: 'Fotos del lote', best: (i, m, n) => `Caja ${i}: la más parecida a la media del lote (${m} mm, ${n} setas)`, others: 'Otras cajas', morePh: (n) => `… y ${n} fotos más`,
      products: { 'Xampinyó granel': 'Champiñón granel', 'Xampinyó safata gran': 'Champiñón bandeja grande', 'Xampinyó safata petita': 'Champiñón bandeja pequeña', 'Crimini calibrat': 'Crimini calibrado', 'Portobello granel': 'Portobello granel', 'Xiitake': 'Shiitake' },
    },
    en: {
      title: 'Size grading report', gen: (d, t) => `Generated on ${d} at ${t}`, prod: 'Product', lot: 'DMP lot', prov: 'Supplier', date: 'Arrival date',
      cal: 'Lot size, maximum cap diameter (mm): (min) P10 – mean – P90 (max)',
      meas: (n, k) => `${n} mushrooms measured in ${k} ${k === 1 ? 'box' : 'boxes'}`,
      lab: { ok: 'OK', warn: 'WARNING', bad: 'NOT OK' }, inr: 'within range', outr: 'out of range', doubt: 'doubtful', doubtNote: (m) => `Doubtful: within ±${m} mm of a limit, inside the tool's possible error.`, range: 'Range', below: 'below', above: 'above', tol: 'Tolerance 10 %',
      prec: (m, p) => `Estimated precision (95 %): mean ±${m} mm · P10 and P90 ±${p} mm`,
      dist: 'Size distribution', diam: 'Diameter (mm)', freq: 'Frequency (no. of mushrooms)',
      boxes: 'Boxes', box: 'Box', cols: ['Box', 'Mushrooms', 'Min', 'P10', 'Mean', 'P90', 'Out of range'], more: (n) => `… and ${n} more boxes`,
      method: 'Method: top-down photo with a reference ruler (38 × 306 mm) resting on the mushrooms; automatic segmentation, diameter = major axis of the ellipse fitted to each clearly visible cap; covered or tilted caps discarded automatically or by hand. Typical error ±3 mm per mushroom.',
      photos: 'Lot photos', best: (i, m, n) => `Box ${i}: closest to the lot mean (${m} mm, ${n} mushrooms)`, others: 'Other boxes', morePh: (n) => `… and ${n} more photos`,
      products: { 'Xampinyó granel': 'Bulk white mushroom', 'Xampinyó safata gran': 'White mushroom, large tray', 'Xampinyó safata petita': 'White mushroom, small tray', 'Crimini calibrat': 'Graded crimini', 'Portobello granel': 'Bulk portobello', 'Xiitake': 'Shiitake' },
    },
  };
  const L = () => T[$('replang').value] || T.ca;
  const dmy = (iso) => (iso && /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso.split('-').reverse().join('/') : iso || '—');
  const prodName = (p) => L().products[p] || p || '—';

  function reportPage1() {
    const t = L(), boxes = boxList(), target = +$('target').value || 3, st = lotStats(boxes, target);
    const W = 1240, H = 1754, c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d'), F = (w, s) => `${w} ${s}px Inter, Arial, sans-serif`;
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
    g.fillStyle = '#1c1d20'; g.fillRect(0, 0, W, 170);
    g.fillStyle = '#fff'; g.font = F(700, 54); g.fillText(t.title, 70, 100);
    g.fillStyle = '#c8bfb3'; g.font = F(500, 24); g.fillText(t.gen(dmy(today()), nowTime()), 70, 142);
    const meta = [[t.prod, prodName(lot.producte)], [t.lot, lot.lot || '—'], [t.prov, lot.proveidor || '—'], [t.date, dmy(lot.entrada)]];
    meta.forEach(([k, v], i) => {
      const x = 70 + (i % 2) * 560, y = 230 + Math.floor(i / 2) * 70;
      g.fillStyle = '#6b6259'; g.font = F(500, 22); g.fillText(k, x, y);
      g.fillStyle = '#1d1a16'; g.font = F(700, 30); g.fillText(String(v).slice(0, 34), x, y + 34);
    });
    g.fillStyle = '#6b6259'; g.font = F(500, 24); g.fillText(t.cal, 70, 420);
    g.fillStyle = '#1d1a16'; g.font = F(700, 76);
    g.fillText(`(${fmt0(st.min)}) ${fmt0(st.p10)} – ${fmt0(st.mean)} – ${fmt0(st.p90)} (${fmt0(st.max)})`, 70, 510);
    g.font = F(500, 26); g.fillStyle = '#6b6259'; g.fillText(t.meas(st.n, st.k), 70, 555);
    // repartiment respecte del rang: dins (verd), dubtosos (groc) i fora (vermell); sense veredicte
    let y0 = 600;
    if (st.ver) {
      const v = st.ver, pc = (x) => Math.round(x * 100) + ' %';
      g.fillStyle = '#f4f1ec'; g.fillRect(70, y0, W - 140, 175);
      let x = 96; g.font = F(700, 30);
      for (const [txt, col] of [[`${pc(v.inn)} ${t.inr}`, '#1d6b33'], [`${pc(v.out)} ${t.outr}`, '#a1261b']]) {
        g.fillStyle = col; g.fillText(txt, x, y0 + 52); x += g.measureText(txt).width + 36;
      }
      const bx = 96, bw = W - 140 - 52, by = y0 + 78, bh = 26;
      let xx = bx;
      for (const [f, col] of [[v.inn, '#2e9e55'], [v.out, '#d04a3a']]) { g.fillStyle = col; g.fillRect(xx, by, bw * f, bh); xx += bw * f; }
      const tx = bx + bw * 0.9; g.strokeStyle = '#1d1a16'; g.lineWidth = 3; g.setLineDash([7, 5]);
      g.beginPath(); g.moveTo(tx, by - 8); g.lineTo(tx, by + bh + 8); g.stroke(); g.setLineDash([]);
      g.font = F(500, 19); g.fillStyle = '#1d1a16'; g.textAlign = 'center'; g.fillText(t.tol, tx, by + bh + 30); g.textAlign = 'left';
      g.font = F(500, 22); g.fillStyle = '#1d1a16';
      g.fillText(`${t.range} ${v.spec[0]}–${v.spec[1]} mm · ${t.outr}: ${pc(v.below)} ${t.below}, ${pc(v.above)} ${t.above}`, 96, y0 + 156);
      y0 += 205;
    }
    g.fillStyle = '#6b6259'; g.font = F(500, 20);
    g.fillText(t.prec(st.ciMean.toFixed(1), st.ciP.toFixed(1)), 70, y0 + 10);
    // histograma
    const all = boxes.flatMap((b) => b.diam), sp = st.ver?.spec, bins = [];
    const lo = Math.floor(Math.min(st.min, sp ? sp[0] : 1e9) / 2) * 2, hi = Math.ceil((Math.max(st.max, sp ? sp[1] : 0) + 0.001) / 2) * 2;
    for (let b = lo; b < hi; b += 2) bins.push({ b, n: all.filter((x) => x >= b && x < b + 2).length, out: sp && (b + 2 <= sp[0] || b >= sp[1]) });
    const mx = Math.max(...bins.map((x) => x.n)), X0 = 130, X1 = W - 70, Y0 = y0 + 90, Y1 = y0 + 400, bw = (X1 - X0) / bins.length;
    g.fillStyle = '#1d1a16'; g.font = F(700, 30); g.fillText(t.dist, 70, y0 + 64);
    g.strokeStyle = '#e2dbd1'; g.lineWidth = 2; g.font = F(500, 20); g.fillStyle = '#6b6259';
    const step = Math.max(1, Math.ceil(mx / 5));
    for (let v = 0; v <= mx; v += step) { const y = Y1 - (v / mx) * (Y1 - Y0); g.beginPath(); g.moveTo(X0, y); g.lineTo(X1, y); g.stroke(); g.textAlign = 'right'; g.fillText(v, X0 - 12, y + 7); }
    g.textAlign = 'center';
    bins.forEach((x, i) => {
      const h = (x.n / mx) * (Y1 - Y0), bx = X0 + i * bw + 2;
      g.fillStyle = x.out ? '#d04a3a' : '#b8875c'; g.fillRect(bx, Y1 - h, bw - 4, h);
      g.fillStyle = '#1d1a16'; if (x.n) g.fillText(x.n, bx + bw / 2 - 2, Y1 - h - 10);
      g.fillStyle = '#6b6259'; if (bins.length <= 16 || i % 2 === 0) g.fillText(x.b, X0 + i * bw, Y1 + 30);
    });
    g.fillText(hi, X1, Y1 + 30);
    g.fillText(t.diam, (X0 + X1) / 2, Y1 + 64);
    if (sp) { // límits del producte
      g.strokeStyle = '#1d1a16'; g.lineWidth = 2; g.setLineDash([8, 6]);
      for (const v of sp) { const x = X0 + (v - lo) / (hi - lo) * (X1 - X0); g.beginPath(); g.moveTo(x, Y0); g.lineTo(x, Y1); g.stroke(); g.fillStyle = '#1d1a16'; g.textAlign = v === sp[0] ? 'right' : 'left'; g.fillText(v + ' mm', x + (v === sp[0] ? -8 : 8), Y0 + 18); }
      g.textAlign = 'center';
      g.setLineDash([]);
    }
    g.save(); g.translate(86, (Y0 + Y1) / 2); g.rotate(-Math.PI / 2); g.fillText(t.freq, 0, 0); g.restore();
    g.textAlign = 'left';
    // taula de caixes
    let y = Y1 + 130; g.fillStyle = '#1d1a16'; g.font = F(700, 30); g.fillText(t.boxes, 70, y - 20);
    const cols = [70, 270, 410, 550, 690, 850, 990], spc = specOf(lot.producte);
    g.font = F(600, 22); g.fillStyle = '#6b6259';
    t.cols.forEach((h, i) => { if (i < 6 || spc) g.fillText(h, cols[i], y + 16); });
    y += 30;
    const maxRows = Math.max(1, Math.floor((H - 130 - y) / 40)), rows = boxes.slice(0, boxes.length > maxRows ? maxRows - 1 : maxRows);
    rows.forEach((b, i) => {
      const d = b.diam, m = d.reduce((a, c) => a + c, 0) / d.length;
      g.strokeStyle = '#e2dbd1'; g.beginPath(); g.moveTo(70, y); g.lineTo(W - 70, y); g.stroke();
      g.fillStyle = '#1d1a16'; g.font = F(500, 24);
      const vb = verdict(d, spc);
      [`${t.box} ${i + 1}`, d.length, Math.min(...d).toFixed(1), pct(d, 10).toFixed(1), m.toFixed(1), pct(d, 90).toFixed(1), vb ? Math.round(vb.out * 100) + ' %' : ''].forEach((s, j) => g.fillText(String(s), cols[j], y + 30));
      y += 40;
    });
    if (boxes.length > rows.length) { g.fillStyle = '#6b6259'; g.fillText(t.more(boxes.length - rows.length), 70, y + 30); }
    g.fillStyle = '#6b6259'; g.font = F(500, 19);
    wrap(g, t.method, 70, H - 90, W - 140, 26);
    return c;
  }
  // Pàgina 2: foto de la caixa amb la mitjana més semblant a la del lot, i la resta de fotos en petit
  function reportPage2() {
    const t = L(), bl = boxList(), st = lotStats(bl, 1);
    const withImg = bl.map((b, i) => ({ b, i, m: b.diam.reduce((a, c) => a + c, 0) / (b.diam.length || 1) })).filter((x) => x.b.diam.length && window.CalibreApp?.hasPhoto(x.b.id));
    if (!st || !withImg.length) return null;
    const best = withImg.reduce((a, x) => (Math.abs(x.m - st.mean) < Math.abs(a.m - st.mean) ? x : a));
    const W = 1240, H = 1754, c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d'), F = (w, sz) => `${w} ${sz}px Inter, Arial, sans-serif`;
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
    g.fillStyle = '#1c1d20'; g.fillRect(0, 0, W, 110);
    g.fillStyle = '#fff'; g.font = F(700, 40); g.fillText(t.photos, 70, 70);
    g.fillStyle = '#c8bfb3'; g.font = F(500, 22); g.textAlign = 'right'; g.fillText([prodName(lot.producte), lot.lot && t.lot + ' ' + lot.lot].filter(Boolean).join(' · '), W - 70, 68); g.textAlign = 'left';
    const others = withImg.filter((x) => x !== best).slice(0, 8);
    const mainH = others.length ? 1080 : 1450;
    const big = window.CalibreApp.annotated(best.b.id, W - 140, mainH);
    g.fillStyle = '#1d1a16'; g.font = F(700, 28);
    g.fillText(t.best(best.i + 1, best.m.toFixed(1), best.b.diam.length), 70, 160);
    g.drawImage(big, (W - big.width) / 2, 185);
    let y = 185 + big.height + 50;
    if (others.length) {
      g.fillStyle = '#1d1a16'; g.font = F(700, 26); g.fillText(t.others, 70, y); y += 20;
      const n = others.length, cols = Math.min(n, 4), cw = (W - 140 - (cols - 1) * 16) / cols, rows = Math.ceil(n / cols);
      const ch = Math.min((H - y - 60) / rows - 34, cw * 1.8);
      others.forEach((x, k) => {
        const im = window.CalibreApp.annotated(x.b.id, cw, ch), cx = 70 + (k % cols) * (cw + 16), cy = y + Math.floor(k / cols) * (ch + 34);
        g.drawImage(im, cx + (cw - im.width) / 2, cy);
        g.fillStyle = '#6b6259'; g.font = F(500, 20); g.textAlign = 'center';
        g.fillText(`${t.box} ${x.i + 1} · ${x.m.toFixed(1)} mm`, cx + cw / 2, cy + im.height + 24); g.textAlign = 'left';
      });
      if (withImg.length - 1 > others.length) { g.fillStyle = '#6b6259'; g.font = F(500, 20); g.fillText(t.morePh(withImg.length - 1 - others.length), 70, H - 30); }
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
  const fileBase = () => [{ ca: 'calibre', es: 'calibre', en: 'size' }[$('replang').value] || 'calibre', lot.producte, lot.lot, today(), $('replang').value.toUpperCase()].filter(Boolean).join('_').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w\-]+/g, '_');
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
    const boxes = boxList(), st = lotStats(boxes, +$('target').value || 3); if (!st) return;
    const t = [`Producte: ${lot.producte}`, `Lot: ${lot.lot}`, `Proveïdor: ${lot.proveidor}`,
      `Calibre: (${fmt0(st.min)}) ${fmt0(st.p10)} - ${fmt0(st.mean)} - ${fmt0(st.p90)} (${fmt0(st.max)}) mm, ${st.n} bolets, ${st.k} caixes`, ...(st.ver ? [st.ver.text] : []), st.msg,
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

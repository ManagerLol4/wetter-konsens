/* Wetter-Konsens – Modul Wasser: Pegel (PEGELONLINE, Pegel der Länder über pegel.js), Abflussvorhersage (GloFAS über Open-Meteo), Talsperren (data/talsperren.json) */
(function () {
  'use strict';
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fmt = (v, d) => window.WK && WK.fmt ? WK.fmt(v, d) : (v == null ? '–' : v.toFixed(d || 0).replace('.', ','));
  const TTL = 15 * 60e3;
  const PO = 'https://www.pegelonline.wsv.de/webservices/rest-api/v2/stations';
  const cache = new Map();   // Ort → { t, p: Promise<data> }
  const series = new Map();  // Pegel-uuid → { t, status, pts, mnw, mhw, mw }
  let wvP = null;            // Bundespegel mit Vorhersage (rund 40, z. B. am Rhein); steht nicht in der Pegelliste
  const withWv = () => wvP || (wvP = getJson(PO + '.json?timeseries=WV').then(l => new Set(l.map(s => s.uuid))).catch(() => { wvP = null; return new Set(); }));
  const open = new Set();    // aufgeklappte Pegel
  const STEP = 5;
  let damAll = false;        // alle Talsperren zeigen statt nur der nächsten
  let limit = STEP;          // so viele Pegel zeigt die Liste
  let rerenderFn = null;
  const bound = new WeakSet();

  // ---------- Hilfen ----------
  // Abruf mit Zeitlimit (auch für den Inhalt): eine hängende Quelle darf den Rest nicht aufhalten
  async function getJson(url, opt, ms) {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms || 12000);
    try {
      const r = await fetch(url, Object.assign({}, opt, { signal: ctl.signal }));
      if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
      return await r.json();
    } finally { clearTimeout(t); }
  }
  function km(lat1, lon1, lat2, lon2) {
    const R = 6371, rad = Math.PI / 180, dLa = (lat2 - lat1) * rad, dLo = (lon2 - lon1) * rad;
    const a = Math.sin(dLa / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLo / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }
  const kmTxt = d => d < 1 ? 'unter 1 km' : fmt(d, d < 10 ? 1 : 0) + ' km';
  // PEGELONLINE schreibt Namen in Großbuchstaben: „KÖLN-DEUTZ“ → „Köln-Deutz“
  const tc = s => String(s || '').toLowerCase().replace(/(^|[\s\-\/(.])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
  const big = v => v == null ? '–' : Math.abs(v) >= 1000 ? Math.round(v).toLocaleString('de-DE') : fmt(v, Math.abs(v) < 10 ? 1 : 0);
  const dDE = s => { const d = new Date(s); return isNaN(d) ? '' : d.toLocaleDateString('de-DE', { day: 'numeric', month: 'numeric', year: 'numeric' }); };
  const dShort = iso => { const p = iso.split('-'); return +p[2] + '.' + +p[1] + '.'; };
  const isoDay = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const STAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.4l2.65 5.4 5.95.86-4.3 4.2 1.02 5.92L12 17l-5.32 2.78L7.7 13.86l-4.3-4.2 5.95-.86z"/></svg>';
  const SPIN = '<svg class="ui" viewBox="0 0 24 24" aria-hidden="true"><path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3 M19.5 4.5v4.2h-4.2"/></svg>';

  // ---------- Laden ----------
  const keyOf = loc => (loc.id != null ? loc.id + '|' : '') + (+loc.lat).toFixed(3) + ',' + (+loc.lon).toFixed(3); // mit Position: „Standort“ wandert
  const part = new Map(); // Ort → bereits geladene Teile, damit jeder Abschnitt sofort erscheint
  function load(loc) {
    const key = keyOf(loc);
    const c = cache.get(key);
    if (c && Date.now() - c.t < TTL) return c.p;
    const data = {}; part.set(key, data);
    const one = (name, fn) => fn(loc).catch(e => { console.warn('Wasser', name, e); return { ok: false }; }).then(v => { data[name] = v; if (rerenderFn) rerenderFn(); });
    const entry = { t: Date.now() };
    entry.p = Promise.all([one('gauges', loadGauges), one('flood', loadFlood), one('dams', loadDams)]).then(() => {
      data.fetched = Date.now();
      const g = data.gauges;
      data.retry = !g.ok || !g.wsvOk || !g.landOk || (!data.flood.ok && !data.flood.empty);
      if (data.retry) entry.t = Date.now() - TTL + 60e3; // Fehlschläge nicht 15 Min. lang merken
      return data;
    });
    cache.set(key, entry);
    return entry.p;
  }

  // Bundeswasserstraßen (PEGELONLINE) und Pegel der Länder; eine Quelle darf ausfallen
  async function loadGauges(loc) {
    if (window.WKPegel) WKPegel.warm(); // Länderdaten gleichzeitig holen
    const [a] = await Promise.allSettled([loadWsv(loc)]);
    const wsv = a.status === 'fulfilled' ? a.value : { radius: 30, all: [], list: [] };
    const [b] = await Promise.allSettled([loadLand(loc, wsv.all)]), land = b.status === 'fulfilled' ? b.value : { list: [] };
    return { ok: a.status === 'fulfilled' || b.status === 'fulfilled', wsvOk: a.status === 'fulfilled', landOk: b.status === 'fulfilled',
      updated: land.updated, radius: wsv.radius, list: wsv.list.concat(land.list).sort((x, y) => x.dist - y.dist) };
  }
  async function loadLand(loc, wsv) {
    if (!window.WKPegel) throw new Error('pegel.js fehlt');
    const L = await WKPegel.land(wsv);
    return { updated: L.updated, list: L.s.map(s => ({
      uuid: s.v == null ? s.id : 'land-' + s.id, land: s.v == null ? null : s.id.slice(0, 2), k: s.k, txt: s.txt, link: s.link, name: s.n, water: s.w, lat: s.la, lon: s.lo, dist: km(loc.lat, loc.lon, s.la, s.lo),
      W: { v: s.v, ts: s.ts, state: s.st, unit: 'cm' }, Q: null, trend: s.d != null ? { d: s.d, h: s.dh } : null, inf: s.inf, il: s.il, erf: s.erf || 0, stt: s.stt, amp: WKPegel.ampel(s),
    })).filter(s => s.dist <= 30 || WKPegel.isFav(s.uuid)) };
  }
  async function loadWsv(loc) {
    const q = r => PO + '.json?latitude=' + loc.lat.toFixed(4) + '&longitude=' + loc.lon.toFixed(4) + '&radius=' + r + '&includeTimeseries=true&includeCurrentMeasurement=true&includeCharacteristicValues=true';
    let radius = 30, st = await getJson(q(30));
    if (!st.length) { radius = 80; st = await getJson(q(80)); }
    // gemerkte Pegel außerhalb des Umkreises dazuholen
    const fav = id => !!window.WKPegel && WKPegel.isFav(id), far = (window.WKPegel ? WKPegel.favs() : []).filter(id => /^[0-9a-f-]{36}$/.test(id) && !st.some(s => s.uuid === id));
    if (far.length) st = st.concat(await getJson(PO + '.json?ids=' + far.join(',') + '&includeTimeseries=true&includeCurrentMeasurement=true&includeCharacteristicValues=true').catch(() => []));
    const all = st.filter(s => s.latitude != null).map(s => ({ w: tc(s.water && s.water.longname), la: s.latitude, lo: s.longitude }));
    const list = st.filter(s => s.latitude != null && (s.timeseries || []).some(t => t.shortname === 'W'))
      .map(s => {
        const w = s.timeseries.find(t => t.shortname === 'W'), qq = s.timeseries.find(t => t.shortname === 'Q');
        const wc = w.currentMeasurement || {}, qc = qq && qq.currentMeasurement;
        return {
          uuid: s.uuid, k: 'wsv', lat: s.latitude, lon: s.longitude, name: tc(s.longname), water: tc(s.water && s.water.longname), km: s.km, agency: tc(s.agency),
          dist: km(loc.lat, loc.lon, s.latitude, s.longitude),
          W: { v: wc.value, ts: wc.timestamp, state: wc.stateMnwMhw || 'unknown', unit: w.unit || 'cm' },
          amp: window.WKPegel && wc.value != null ? WKPegel.ampel({ v: wc.value, st: wc.stateMnwMhw || 'unknown', ...WKPegel.kenn(w) }) : null,
          Q: qc && qc.value != null ? { v: qc.value, unit: qq.unit || 'm³/s' } : null,
        };
      })
      .sort((a, b) => fav(b.uuid) - fav(a.uuid) || a.dist - b.dist);
    list.splice(Math.max(6, list.filter(s => fav(s.uuid)).length + 3));
    // Trend der letzten 24 Std. – jede Station darf einzeln fehlen
    const tr = await Promise.allSettled(list.map(s => getJson(PO + '/' + s.uuid + '/W/measurements.json?start=P1D')));
    tr.forEach((r, i) => {
      if (r.status !== 'fulfilled' || !r.value.length) return;
      const m = r.value, a = m[0], b = m[m.length - 1];
      list[i].trend = { d: b.value - a.value, h: Math.round((Date.parse(b.timestamp) - Date.parse(a.timestamp)) / 36e5) };
    });
    return { radius, all, list };
  }

  // GloFAS-Raster (ca. 5 km): an der genauen Stelle liegt oft nur ein Bach. Daher 5×5 Zellen im Umkreis
  // von etwa 10 km abfragen und die mit dem größten mittleren Abfluss nehmen (der größere Fluss in der Nähe).
  async function loadFlood(loc) {
    const la = [], lo = [], st = [-0.1, -0.05, 0, 0.05, 0.1];
    for (const dy of st) for (const dx of st) { la.push((loc.lat + dy).toFixed(3)); lo.push((loc.lon + dx).toFixed(3)); }
    const vars = 'river_discharge,river_discharge_median,river_discharge_mean,river_discharge_min,river_discharge_max,river_discharge_p25,river_discharge_p75';
    const res = await getJson('https://flood-api.open-meteo.com/v1/flood?latitude=' + la.join(',') + '&longitude=' + lo.join(',') + '&daily=' + vars + '&past_days=7&forecast_days=30');
    const all = (Array.isArray(res) ? res : [res]).filter(r => r && r.daily && r.daily.time);
    const avg = a => { const v = a.filter(x => x != null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : -1; };
    let best = null;
    for (const r of all) {
      const m = avg(r.daily.river_discharge_median || r.daily.river_discharge || []);
      const d = km(loc.lat, loc.lon, r.latitude, r.longitude);
      if (!best || m > best.m * 1.02 || (m >= best.m * 0.98 && d < best.d)) best = { r, m, d };
    }
    if (!best || best.m < 0) return { ok: false, empty: true };
    const D = best.r.daily, pick = (k, i) => D[k] ? D[k][i] : null;
    const days = D.time.map((t, i) => {
      const med = pick('river_discharge_median', i) != null ? pick('river_discharge_median', i) : pick('river_discharge_mean', i) != null ? pick('river_discharge_mean', i) : pick('river_discharge', i);
      return { t, med, mean: pick('river_discharge_mean', i), min: pick('river_discharge_min', i), max: pick('river_discharge_max', i),
        p25: pick('river_discharge_p25', i), p75: pick('river_discharge_p75', i) };
    }).filter(d => d.med != null);
    const today = isoDay(new Date());
    let ti = days.findIndex(d => d.t === today);
    if (ti < 0) ti = Math.min(7, days.length - 1);
    return { ok: days.length > 5, lat: best.r.latitude, lon: best.r.longitude, dist: best.d, days, ti };
  }

  async function loadDams(loc) {
    let j;
    try { j = await getJson('data/talsperren.json', { cache: 'no-cache' }); }
    catch (e) { return { ok: false, missing: true }; } // Datei gibt es (noch) nicht: Abschnitt still weglassen
    const list = (j.reservoirs || []).filter(r => r.lat != null && r.lon != null)
      .map(r => Object.assign({}, r, { dist: km(loc.lat, loc.lon, r.lat, r.lon) }))
      .filter(r => r.dist <= 150).sort((a, b) => a.dist - b.dist).slice(0, 12); // nächstgelegene zuerst
    return { ok: true, updated: j.updated, list };
  }

  // 7-Tage-Verlauf eines Pegels, erst beim Aufklappen
  function loadSeries(uuid) {
    const c = series.get(uuid);
    if (c && (c.status === 'loading' || Date.now() - c.t < TTL)) return;
    const e = { t: Date.now(), status: 'loading' };
    if (uuid.startsWith('lhp-')) return; // nur Einstufung, kein Verlauf
    series.set(uuid, e);
    if (uuid.startsWith('land-')) {
      const id = uuid.slice(5);
      Promise.all([WKPegel.history(id), WKPegel.levels(), WKPegel.forecast(id).catch(() => null)]).then(([pts, all, fc]) => {
        const s = all.find(x => x.id === id) || {};
        Object.assign(e, { status: 'ok', hourly: true, pts, mnw: s.mnw, mhw: s.mhw, mw: s.mw, fc: fc && fc.p, fcAt: fc && fc.at, est: !!(fc && fc.est), hi: fc && fc.hi });
        // eigener Ausblick auf 3 Tage, wenn es keine amtliche Vorhersage gibt; kommt nach, sobald der Regen geladen ist
        const A = window.WKAusblick, S = A && (!fc || fc.est) && pts.length && Date.now() - pts[pts.length - 1][0] < 4 * 36e5 ? A.size(s) : null;
        if (S) A.rain(s.la, s.lo).then(R => { e.out = A.join(A.brook(S, pts, R), e.est ? e.fc : null, e.hi); if (e.out && rerenderFn) rerenderFn(); }).catch(() => { /* dann ohne Ausblick */ });
      }).catch(() => { e.status = 'err'; e.t = Date.now() - TTL + 60e3; }).then(() => { if (rerenderFn) rerenderFn(); });
      return;
    }
    Promise.allSettled([getJson(PO + '/' + uuid + '/W/measurements.json?start=P7D'), getJson(PO + '/' + uuid + '/W.json?includeCharacteristicValues=true'),
      withWv().then(l => l.has(uuid) ? getJson(PO + '/' + uuid + '/WV/measurements.json') : [])]).then(([m, cv, wv]) => {
      if (m.status !== 'fulfilled' || !m.value.length) { e.status = 'err'; e.t = Date.now() - TTL + 60e3; }
      else {
        e.status = 'ok';
        e.pts = m.value.filter(p => p.value != null).map(p => [Date.parse(p.timestamp), p.value]);
        if (wv.status === 'fulfilled' && wv.value.length) { e.fc = wv.value.filter(p => p.value != null).map(p => [Date.parse(p.timestamp), p.value]); e.fcAt = Date.parse(wv.value[0].initialized); }
        const vals = cv.status === 'fulfilled' ? cv.value.characteristicValues || [] : [];
        const g = k => { const x = vals.find(v => v.shortname === k); return x && x.value != null ? x.value : null; };
        e.mnw = g('MNW'); e.mhw = g('MHW'); e.mw = g('MW');
      }
      if (rerenderFn) rerenderFn();
    });
  }

  // ---------- Darstellung ----------
  function parts(data, loc) {
    data = data || (loc && part.get(keyOf(loc)));
    data = data || {};
    const wait = '<div class="wt-load"><span class="spin">' + SPIN + '</span>Lädt …</div>', L = { say: 'lädt …' };
    const p = (id, title, d, say, fn) => ({ id, title, ...(d ? say(d) : L), html: d ? fn(d) : wait });
    return [p('e-pegel', 'Bäche und Flüsse', data.gauges, gaugesSay, gaugesHtml), p('e-dams', 'Talsperren', data.dams, damsSay, damsHtml), p('e-flood', 'Flussvorhersage 30 Tage', data.flood, floodSay, floodHtml)];
  }
  // Kurzfassung je Bereich für die zugeklappte Zeile: { say, c } mit c = Ampelfarbe g, y, r
  const shown = g => { const P = window.WKPegel; return g.list.filter(s => !P || P.has(s.k) || P.isFav(s.uuid)); };
  function gaugesSay(g) {
    if (!g.ok) return { say: 'gerade nicht erreichbar' };
    const L = shown(g).filter(s => s.amp || s.stt), col = s => s.amp ? s.amp.c : 'r';
    if (!L.length) return { say: g.list.length ? 'keine Einstufung für die Auswahl' : 'kein Pegel in der Nähe' };
    const c = L.some(s => col(s) === 'r') ? 'r' : L.some(s => col(s) === 'y') ? 'y' : 'g';
    if (c === 'g') return { c, say: L.length === 1 ? 'Ein Pegel, unauffällig' : (L.length === shown(g).length ? 'Alle ' : '') + L.length + ' Pegel unauffällig' };
    const H = L.filter(s => col(s) === c).sort((a, b) => a.dist - b.dist), s = H[0];
    return { c, say: s.water + ' ' + s.name + ': ' + (s.amp ? s.amp.t : s.stt) + (H.length > 1 ? ', ' + (H.length - 1) + (H.length > 2 ? ' weitere' : ' weiterer') : '') };
  }
  const damPc = r => r.percent != null ? r.percent : r.volume_hm3 != null && r.capacity_hm3 ? r.volume_hm3 / r.capacity_hm3 * 100 : null;
  function damsSay(d) {
    if (!d.ok) return { say: 'gerade nicht erreichbar' };
    const v = d.list.map(damPc).filter(x => x != null);
    if (!v.length) return { say: 'keine Daten für diese Region' };
    const m = v.reduce((a, b) => a + b, 0) / v.length, am = window.WKPegel ? WKPegel.damAmpel(m) : null;
    return { c: am && am.c, say: 'Im Schnitt zu ' + fmt(m) + ' % gefüllt' };
  }
  // Text aufklappbar, damit Erklärungen und Quellen nicht die Liste erschlagen
  const why = t => '<details class="wt-why"><summary>Erklärung und Quellen</summary><p class="wt-note">' + t + '</p></details>';

  const STATE = { low: ['Niedrigwasser', 'low'], normal: ['normal', 'norm'], high: ['Hochwasser', 'high'], 'out-dated': ['Messwert veraltet', 'old'],
    info1: ['Informationswert 1 erreicht', 'high'], info2: ['Informationswert 2 erreicht', 'high'], info3: ['Informationswert 3 erreicht', 'high'] };

  const RETRY = '<button class="wt-more" data-wt-retry>Noch einmal versuchen</button>';
  function gaugesHtml(g) {
    const head = '<section class="sec wt"><div class="sec-h"><h2>Pegel in der Nähe</h2><span>antippen für Verlauf, Stern zum Merken</span></div>';
    const lands = window.WKPegel && g && g.list ? Object.keys(WKPegel.PORTAL).filter(k => g.list.some(s => s.land === k)) : [];
    const note = why('Grün: üblicher Stand, Gelb: eher niedrig oder erhöht, Rot: Niedrig- oder Hochwasser. Ohne Zentimeterangabe heißt Grün nur, dass kein Hochwasser gemeldet ist. Bundeswasserstraßen: PEGELONLINE (WSV). Bäche und Flüsse: Datenquelle <a href="https://www.hochwasserzentralen.de" target="_blank" rel="noopener">www.hochwasserzentralen.de</a>' + (g && g.updated ? ', Stand ' + new Date(g.updated).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '') + '. ' + (lands.length ? 'Wasserstände: ' + lands.map(k => '<a href="' + WKPegel.PORTAL[k][1] + '" target="_blank" rel="noopener">' + esc(WKPegel.PORTAL[k][0]) + '</a>').join(', ') + '. Ohne Zentimeterangabe gibt es' : 'Dort gibt es') + ' nur die Hochwasserlage, den Messwert zeigt der Link beim Land. Ungeprüfte Rohdaten.');
    if (!g || !g.ok) return head + '<p class="wt-msg">Pegeldaten gerade nicht erreichbar.</p>' + RETRY + '</section>';
    const P = window.WKPegel, cnt = k => g.list.filter(s => s.k === k).length;
    const chips = P ? '<div class="wt-chips" role="group" aria-label="Gewässerarten">' + P.KINDS.map(([k, l]) =>
      '<button data-wt-k="' + k + '" aria-pressed="' + P.has(k) + '"' + (P.has(k) ? ' class="on"' : '') + '>' + l + ' <small>' + cnt(k) + '</small></button>').join('') + '</div>' : '';
    const miss = (g.wsvOk ? '' : '<p class="wt-msg">Bundeswasserstraßen gerade nicht erreichbar.</p>') + (g.landOk ? '' : '<p class="wt-msg">Bäche und Flüsse gerade nicht erreichbar.</p>') + (g.wsvOk && g.landOk ? '' : RETRY);
    const isFav = s => !!P && P.isFav(s.uuid);
    const hits = g.list.filter(s => !P || P.has(s.k) || isFav(s)).sort((a, b) => isFav(b) - isFav(a) || a.dist - b.dist), max = limit + hits.filter(isFav).length;
    if (!hits.length) return head + chips + miss + '<p class="wt-msg">' + (P && !P.kinds().length ? 'Wähle oben mindestens eine Gewässerart aus.' : 'Für diese Auswahl gibt es in der Nähe keinen Pegel.') + '</p>' + note + '</section>';
    const rows = hits.slice(0, max).map(s => {
      const st = s.amp ? [s.amp.t, 'amp ' + s.amp.c] : s.stt ? [s.stt, 'high'] : s.W.state === 'lhp' ? [s.txt, 'high'] : s.W.v == null && s.txt ? [s.txt, 'norm'] : STATE[s.W.state], isOpen = open.has(s.uuid);
      const age = s.W.ts ? (Date.now() - Date.parse(s.W.ts)) / 36e5 : null;
      let trend = '';
      if (s.trend) {
        const d = s.trend.d, a = Math.abs(d);
        trend = a < 3 ? 'gleichbleibend' : (d > 0 ? 'steigt, ' : 'fällt, ') + (d > 0 ? '+' : '−') + fmt(a) + ' cm in ' + (s.trend.h >= 20 ? '24' : s.trend.h) + ' Std.';
      }
      const sub = [kmTxt(s.dist) + ' entfernt'];
      if (s.Q) sub.push('Abfluss ' + big(s.Q.v) + '\u00a0' + s.Q.unit);
      if (age != null && age > 3) sub.push('Stand ' + new Date(s.W.ts).toLocaleString('de-DE', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' Uhr');
      return '<div class="wt-gw' + (isOpen ? ' open' : '') + '"><div class="wt-gr">' + (P ? '<button class="wt-star" data-wt-fav="' + esc(s.uuid) + '" aria-pressed="' + isFav(s) + '" aria-label="' + esc(s.water + ' ' + s.name) + (isFav(s) ? ' nicht mehr merken' : ' merken') + '">' + STAR + '</button>' : '') + '<button class="wt-g" data-wt-st="' + esc(s.uuid) + '" aria-expanded="' + isOpen + '">' +
        '<span class="wt-gn"><b>' + esc(s.water) + '</b> ' + esc(s.name) + '<small>' + esc(sub.join(', ')) + '</small></span>' +
        '<span class="wt-gv">' + (s.W.v == null && s.txt ? '' : '<span class="wt-w">' + (s.W.v != null ? fmt(s.W.v) : '–') + '<small> ' + esc(s.W.unit) + '</small></span>') +
        (trend ? '<small class="wt-tr' + (s.trend.d >= 3 ? ' up' : s.trend.d <= -3 ? ' dn' : '') + '">' + esc(trend) + '</small>' : '') +
        (st ? '<small class="wt-st ' + st[1] + '">' + esc(st[0]) + '</small>' : '') + '</span></button></div>' +
        (isOpen ? '<div class="wt-det">' + seriesHtml(s) + '</div>' : '') + '</div>';
    }).join('');
    return head + chips + '<p class="wt-msg">Antippen zeigt den Verlauf, der Stern merkt den Pegel.</p>' + miss + (g.radius > 30 && hits.some(s => s.k === 'wsv') ? '<p class="wt-msg">Im Umkreis von 30 km gibt es keine Bundeswasserstraße, dafür wurde bis 80 km gesucht.</p>' : '') +
      '<div class="wt-gl">' + rows + '</div>' +
      (hits.length > max ? '<button class="wt-more" data-wt-more>Weitere anzeigen (' + (hits.length - max) + ')</button>' : '') + note + '</section>';
  }

  // Spanne als Fläche: Spalten a (unten) und b (oben) der Punkte
  const fan = (O, a, b, x, y, cls) => '<polygon class="' + cls + '" points="' + O.map(p => x(p[0]) + ',' + y(p[a])).join(' ') + ' ' + O.map(p => x(p[0]) + ',' + y(p[b])).reverse().join(' ') + '"/>';
  const von = (a, b) => fmt(a) === fmt(b) ? 'etwa ' + fmt(a) : fmt(a) + ' bis ' + fmt(b);
  const landLink = s => s.land && s.link ? '<p class="wt-cap"><a href="' + esc(s.link) + '" target="_blank" rel="noopener">Pegel beim Betreiber ansehen ↗</a></p>' : '';
  function seriesHtml(s) {
    if (s.W.v == null && s.txt) return '<p class="wt-cap">Einstufung des Landes: ' + esc(s.txt) + (s.W.ts ? ', gemessen ' + new Date(s.W.ts).toLocaleString('de-DE', { weekday: 'short', hour: '2-digit', minute: '2-digit' }) + ' Uhr' : '') + '.' +
      (s.link ? ' <a href="' + esc(s.link) + '" target="_blank" rel="noopener">Wasserstand und Verlauf beim Land ansehen ↗</a>' : '') + '</p>';
    const e = series.get(s.uuid);
    if (!e || e.status === 'loading') return '<div class="wt-load sm"><span class="spin">' + SPIN + '</span>Lade Verlauf der letzten 7 Tage …</div>';
    if (e.status === 'err') return '<p class="wt-msg">Verlauf gerade nicht abrufbar. Zum erneuten Versuch zu- und wieder aufklappen.</p>';
    const P = e.pts.filter((p, i) => e.hourly || i % 4 === 0 || i === e.pts.length - 1); // stündlich reicht
    if (P.length < 3) return '<p class="wt-msg">' + (e.hourly ? 'Der Verlauf wird gerade erst aufgezeichnet und füllt sich in den nächsten Stunden.' : 'Zu wenige Messwerte für einen Verlauf.') + '</p>' + landLink(s);
    const W = 360, top = 14, ch = 110, Hh = top + ch + 20;
    const t1 = Date.now(), t0 = t1 - 7 * 864e5, end = P[P.length - 1];
    // Vorhersage ab dem letzten Messwert, höchstens 3 Tage
    const O = e.out && e.out[0][0] >= end[0] - 36e5 ? e.out : null; // eigener Ausblick mit Spanne
    const F = (O ? O.map(p => [p[0], p[2]]) : e.fc || []).filter(p => p[0] > end[0] && p[0] <= t1 + 3 * 864e5), tE = F.length ? Math.max(t1, F[F.length - 1][0]) : t1;
    const both = P.concat(F, O ? O.map(p => [p[0], p[1]]) : [], O ? O.map(p => [p[0], p[4]]) : []);
    let lo = Math.min(...both.map(p => p[1])), hi = Math.max(...both.map(p => p[1]));
    const span0 = Math.max(hi - lo, 20);
    // MNW/MHW nur einbeziehen, wenn sie das Bild nicht völlig stauchen
    const refs = [['MNW', e.mnw, 'mnw'], ['MHW', e.mhw, 'mhw']].filter(r => r[1] != null);
    const shown = refs.filter(r => r[1] >= lo - span0 * 1.5 && r[1] <= hi + span0 * 1.5);
    shown.forEach(r => { lo = Math.min(lo, r[1]); hi = Math.max(hi, r[1]); });
    const pad = Math.max((hi - lo) * 0.12, 5); lo -= pad; hi += pad;
    const x = t => ((t - t0) / (tE - t0) * W).toFixed(1), y = v => (top + (hi - v) / (hi - lo) * ch).toFixed(1);
    const path = 'M' + P.map(p => x(Math.max(p[0], t0)) + ' ' + y(p[1])).join('L');
    const area = path + 'L' + x(Math.max(P[P.length - 1][0], t0)) + ' ' + (top + ch) + 'L' + x(Math.max(P[0][0], t0)) + ' ' + (top + ch) + 'Z';
    let ticks = '';
    const d = new Date(t0); d.setHours(0, 0, 0, 0);
    for (d.setDate(d.getDate() + 1); d.getTime() < tE; d.setDate(d.getDate() + 1)) {
      const xx = x(d.getTime());
      ticks += '<line class="wt-grid" x1="' + xx + '" x2="' + xx + '" y1="' + top + '" y2="' + (top + ch) + '"/>' +
        (xx < W - 30 ? '<text x="' + (+xx + 3) + '" y="' + (Hh - 4) + '">' + d.toLocaleDateString('de-DE', { weekday: 'short' }).replace('.', '') + '</text>' : '');
    }
    const lines = shown.map(r => '<line class="wt-ref ' + r[2] + '" x1="0" x2="' + W + '" y1="' + y(r[1]) + '" y2="' + y(r[1]) + '"/>' +
      '<text class="wt-reft" x="' + (W - 2) + '" y="' + (+y(r[1]) - 4).toFixed(1) + '" text-anchor="end">' + r[0] + ' ' + fmt(r[1]) + '</text>').join('');
    const yl = '<text x="2" y="' + (top + 10) + '">' + fmt(hi) + ' cm</text><text x="2" y="' + (top + ch - 4) + '">' + fmt(lo) + '</text>';
    const vmin = Math.min(...P.map(p => p[1])), vmax = Math.max(...P.map(p => p[1]));
    const svg = '<svg viewBox="0 0 ' + W + ' ' + Hh + '" role="img" aria-label="Wasserstand ' + esc(s.water + ' ' + s.name) + ' in den letzten 7 Tagen, zwischen ' + fmt(vmin) + ' und ' + fmt(vmax) + ' Zentimetern">' +
      '<line class="wt-grid" x1="0" x2="' + W + '" y1="' + (top + ch) + '" y2="' + (top + ch) + '"/>' + ticks + lines +
      '<path class="wt-area" d="' + area + '"/>' + (O ? fan(O, 1, 4, x, y, 'wt-f1') + fan(O, 1, 3, x, y, 'wt-f2') : '') + '<path class="wt-line" d="' + path + '"/>' +
      (F.length ? '<line class="wt-now" x1="' + x(t1) + '" x2="' + x(t1) + '" y1="' + top + '" y2="' + (top + ch) + '"/><path class="wt-line wt-fc" d="M' + [end].concat(F).map(p => x(p[0]) + ' ' + y(p[1])).join('L') + '"/>' : '') + yl + '</svg>';
    const hidden = refs.filter(r => shown.indexOf(r) < 0);
    const span = (t1 - P[0][0]) / 36e5;
    let cap = (span > 150 ? 'Wasserstand der letzten 7 Tage, ' : 'Wasserstand der letzten ' + (span < 48 ? Math.round(span) + ' Stunden, ' : Math.round(span / 24) + ' Tage, ')) + fmt(vmin) + ' bis ' + fmt(vmax) + ' cm.';
    if (O) {
      const l = O[O.length - 1], top = O.reduce((a, p) => p[3] > a[3] ? p : a), bad = Math.max(...O.map(p => p[4])), wann = t => t === l[0] ? 'zum Ende hin' : 'am ' + new Date(t).toLocaleDateString('de-DE', { weekday: 'long' }) + ' gegen ' + new Date(t).toLocaleTimeString('de-DE', { hour: 'numeric' });
      const h24 = O.reduce((a, p) => Math.abs(p[0] - O[0][0] - 864e5) < Math.abs(a[0] - O[0][0] - 864e5) ? p : a);
      cap = 'Geschätzter Ausblick: in 24 Stunden ' + von(h24[1], h24[3]) + ' cm, in 3 Tagen ' + von(l[1], l[3]) + ' cm. ' + (top[3] >= end[1] + 5 ? 'Am höchsten könnte es ' + wann(top[0]) + ' werden, ungünstig bis ' + fmt(bad) + ' cm. ' : 'Ein deutlicher Anstieg ist nicht zu erwarten. ') +
        'Dunkle Fläche: hier landet der Stand meistens, helle Fläche: ungünstiger Fall. Gerechnet aus Verlauf und Regenvorhersage, keine amtliche Vorhersage; plötzlicher Starkregen kann mehr bringen. ' + cap;
    } else if (F.length && e.est) {
      const k = e.fc.length - F.length, top = F.reduce((a, p) => p[1] > a[1] ? p : a), max = Math.max(...(e.hi || []).slice(k), top[1]), uhr = t => new Date(t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
      cap = 'Eigene grobe Schätzung bis ' + uhr(F[F.length - 1][0]) + ' Uhr (gepunktet): ' + (top[1] >= end[1] + 3 ? 'steigt auf etwa ' + fmt(top[1]) + ' cm gegen ' + uhr(top[0]) + ' Uhr, möglich sind bis ' + fmt(max) + ' cm' : 'kein deutlicher Anstieg erwartet') + '. Berechnet aus Pegelverlauf und Regen, keine amtliche Vorhersage. ' + cap;
    } else if (F.length) {
      const at = h => F.reduce((a, p) => Math.abs(p[0] - t1 - h * 36e5) < Math.abs(a[0] - t1 - h * 36e5) ? p : a), last = Math.round((F[F.length - 1][0] - t1) / 36e5);
      cap = 'Vorhersage (gepunktet): in 24 Stunden etwa ' + fmt(at(24)[1]) + ' cm' + (last > 30 ? ', in ' + (last > 47 ? '2 Tagen' : last + ' Stunden') + ' etwa ' + fmt(at(Math.min(48, last))[1]) + ' cm' : '') +
        (e.fcAt ? ' (Stand ' + new Date(e.fcAt).toLocaleString('de-DE', { weekday: 'short', hour: '2-digit', minute: '2-digit' }) + ' Uhr)' : '') + '. ' + cap;
    }
    const NAME = { MNW: 'mittleres Niedrigwasser (MNW)', MHW: 'mittleres Hochwasser (MHW)' };
    if (shown.length) cap += ' Gestrichelt: ' + shown.map(r => NAME[r[0]]).join(' und ') + '.';
    if (hidden.length) cap += ' ' + hidden.map(r => (r[0] === 'MHW' ? 'Mittleres Hochwasser' : 'Mittleres Niedrigwasser') + ' liegt bei ' + fmt(r[1]) + ' cm').join(', ') + '.';
    if (!refs.length && !s.inf) cap += ' Für diesen Pegel gibt es keine Kennwerte für Niedrig- und Hochwasser.';
    else if (e.mw != null) cap += ' Mittlerer Wasserstand ' + fmt(e.mw) + ' cm.';
    if (s.il && s.inf) {
      const L = s.inf.map((v, i) => s.il[i] + ' ab ' + fmt(v) + ' cm'), own = L.slice(0, s.erf), off = L.slice(s.erf);
      if (own.length) cap += ' Erfahrungswerte aus den Messungen, nicht amtlich: ' + own.join(', ') + '.';
      if (off.length) cap += ' Warnwerte des Betreibers: ' + off.join(', ') + '.';
    }
    else if (s.inf) cap += ' Informationswerte des Landes: ' + s.inf.map(v => fmt(v)).join(' / ') + ' cm.';
    return '<div class="wt-chart">' + svg + '</div><p class="wt-cap">' + esc(cap) + '</p>' + landLink(s);
  }

  function floodCalc(f) {
    const D = f.days, ti = f.ti, now = D[ti];
    const win = (a, b) => { const v = D.slice(a, b).map(d => d.med); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
    const soon = win(ti + 2, ti + 5), base = now.med || 0.001;
    let line;
    if (soon == null) line = 'Für die nächsten Tage liegen keine Werte vor.';
    else {
      const r = soon / base;
      line = r > 1.5 ? 'Der Abfluss steigt in den nächsten Tagen deutlich.' : r > 1.1 ? 'Der Abfluss steigt in den nächsten Tagen leicht.' :
        r < 0.67 ? 'Der Abfluss geht in den nächsten Tagen deutlich zurück.' : r < 0.9 ? 'Der Abfluss geht in den nächsten Tagen leicht zurück.' : 'Der Abfluss bleibt in den nächsten Tagen etwa gleich.';
    }
    return { D, ti, now, base, line };
  }
  const floodSay = f => ({ say: f.ok ? floodCalc(f).line.replace('in den nächsten Tagen ', '').replace(/\.$/, '') : f.empty ? 'keine Werte für diesen Ort' : 'gerade nicht erreichbar' });
  function floodHtml(f) {
    const head = '<section class="sec wt"><div class="sec-h"><h2>Abflussvorhersage</h2><span>nächste 30 Tage</span></div>';
    if (!f || !f.ok) return head + '<p class="wt-msg">' + (f && f.empty ? 'Für diesen Ort liefert das Abflussmodell keine Werte.' : 'Abflussvorhersage gerade nicht erreichbar. Bitte später noch einmal aktualisieren.') + '</p></section>';
    const { D, ti, now, base, line } = floodCalc(f);
    let more = '';
    const w2 = D[Math.min(ti + 14, D.length - 1)];
    if (w2 && w2.p25 != null && w2.p75 != null && w2.med > 0 && (w2.p75 - w2.p25) / w2.med > 0.8) more += ' Ab der zweiten Woche gehen die Modellläufe weit auseinander.';
    const peak = D.slice(ti + 1).reduce((a, d) => d.max != null && (!a || d.max > a.max) ? d : a, null);
    if (peak && peak.max > base * 2.5 && peak.max > 5) more += ' Einzelne Läufe zeigen bis ' + big(peak.max) + '\u00a0m³/s (um den ' + dShort(peak.t) + ').';
    const d7 = D[Math.min(ti + 7, D.length - 1)];
    const stats = '<div class="stats"><div class="stat"><div class="k">Heute</div><div class="v">' + big(now.med) + '<small class="wt-u"> m³/s</small></div><div class="s">Modellwert, nicht gemessen</div></div>' +
      '<div class="stat"><div class="k">In 7 Tagen (' + dShort(d7.t) + ')</div><div class="v">' + big(d7.med) + '<small class="wt-u"> m³/s</small></div><div class="s">' +
      (d7.p25 != null && d7.p75 != null ? 'Wahrscheinlich ' + big(d7.p25) + ' bis ' + big(d7.p75) : '') + '</div></div></div>';
    const small = f.days.reduce((m, d) => Math.max(m, d.med), 0) < 2;
    return head + '<p class="wt-lead">' + esc(line) + '</p>' + (more ? '<p class="wt-sub">' + esc(more.trim()) + '</p>' : '') + plume(D, ti) + stats +
      why('Modellrechnung GloFAS (Copernicus) auf grobem Raster von etwa 5 km. Gezeigt wird der größte Fluss im Umkreis von rund 10 km (' + kmTxt(f.dist) + ' vom Ort)' +
      (small ? ', hier offenbar nur ein kleines Gewässer' : '') + '. Die Werte können deutlich von Pegelmessungen abweichen.') + '</section>';
  }

  // Fächer wie der Modellfächer: Band min–max hell, p25–p75 dunkler, Median als Linie, Markierung „heute“
  function plume(D, ti) {
    const W = 360, top = 16, ch = 120, Hh = top + ch + 20, n = D.length;
    const val = (d, k) => d[k] != null ? d[k] : d.med;
    // Ausreißer einzelner Läufe sollen den Fächer nicht plattdrücken: oben kappen, wenn sie weit über der mittleren Hälfte liegen
    const hiAll = Math.max(...D.map(d => val(d, 'max'))), hiCore = Math.max(...D.map(d => Math.max(val(d, 'p75'), d.med))) * 1.6;
    const cut = hiAll > hiCore;
    let hi = (cut ? hiCore : hiAll) * 1.08, lo = 0;
    if (hi <= 0) hi = 1;
    const x = i => (i / (n - 1) * W).toFixed(1), y = v => (top + (hi - Math.min(v, hi)) / (hi - lo) * ch).toFixed(1);
    const band = (a, b) => D.map((d, i) => x(i) + ',' + y(val(d, a))).join(' ') + ' ' + D.map((d, i) => x(i) + ',' + y(val(d, b))).reverse().join(' ');
    const med = 'M' + D.map((d, i) => x(i) + ' ' + y(d.med)).join('L');
    let ticks = '';
    D.forEach((d, i) => {
      if (i === ti || (i - ti) % 7 !== 0 || i <= 0 || i >= n - 3) return;
      ticks += '<line class="wt-grid" x1="' + x(i) + '" x2="' + x(i) + '" y1="' + top + '" y2="' + (top + ch) + '"/><text x="' + x(i) + '" y="' + (Hh - 4) + '" text-anchor="middle">' + dShort(d.t) + '</text>';
    });
    const nowx = x(ti);
    const axis = '<text x="2" y="' + (top + 10) + '">' + big(hi) + ' m³/s</text>';
    const iPk = D.reduce((a, d, i) => i >= ti && d.med > D[a].med ? i : a, ti);
    const pk = iPk !== ti ? '<text class="wt-ext" x="' + x(iPk) + '" y="' + (+y(D[iPk].med) - 6).toFixed(1) + '" text-anchor="' + (iPk > n - 4 ? 'end' : 'middle') + '">' + big(D[iPk].med) + '</text>' : '';
    return '<div class="wt-chart wt-fl"><svg viewBox="0 0 ' + W + ' ' + Hh + '" role="img" aria-label="Abflussvorhersage für 30 Tage, heute ' + big(D[ti].med) + ' Kubikmeter pro Sekunde, Höchstwert im Median ' + big(D[iPk].med) + '">' +
      '<line class="wt-grid" x1="0" x2="' + W + '" y1="' + (top + ch) + '" y2="' + (top + ch) + '"/>' + ticks +
      '<polygon class="wt-b1" points="' + band('min', 'max') + '"/><polygon class="wt-b2" points="' + band('p25', 'p75') + '"/>' +
      '<line class="wt-now" x1="' + nowx + '" x2="' + nowx + '" y1="' + (top - 6) + '" y2="' + (top + ch) + '"/>' +
      '<text x="' + nowx + '" y="' + (Hh - 4) + '" text-anchor="middle">heute</text><text x="0" y="' + (Hh - 4) + '">' + dShort(D[0].t) + '</text>' +
      '<path class="wt-med" d="' + med + '"/>' + pk + axis + '</svg>' +
      '<div class="wt-key"><span><i class="k1"></i>Spanne aller Läufe</span><span><i class="k2"></i>Mittlere Hälfte</span><span><i class="k3"></i>Median</span>' + (cut ? '<span>Spitzen einzelner Läufe oben abgeschnitten</span>' : '') + '</div></div>';
  }

  // ---------- Verlauf einer Talsperre ----------
  const DAY = 864e5, RANGE = [[30, 'Ausblick'], [92, '3 Monate'], [365, '1 Jahr'], [0, 'Alles']];
  let damRange = 365;
  const damPos = new Map();
  function loadDam(id, r) {
    const k = 'dam-' + id, c = series.get(k);
    if (!window.WKPegel || (c && c.status !== 'err' && Date.now() - c.t < TTL)) return;
    const e = { t: Date.now(), status: 'loading' }; series.set(k, e);
    WKPegel.damHistory(id).then(p => {
      e.pts = p; e.status = 'ok';
      if (window.WKAusblick && r && p.length > 44 && !WKAusblick.konstant(id)) WKAusblick.rain(r.lat, r.lon).then(R => { e.rain = R; if (rerenderFn) rerenderFn(); }).catch(() => { /* dann ohne Ausblick */ });
    }).catch(() => { e.status = 'err'; }).then(() => { if (rerenderFn) rerenderFn(); });
  }
  function damHtml(r, pc) {
    const link = r.source_url && /^https?:\/\//.test(r.source_url) ? '<p class="wt-cap"><a href="' + esc(r.source_url) + '" target="_blank" rel="noopener">Talsperre beim Betreiber ansehen ↗</a></p>' : '';
    const e = series.get('dam-' + r.id);
    if (!e || e.status === 'loading') return '<div class="wt-load sm"><span class="spin">' + SPIN + '</span>Lade Verlauf …</div>';
    if (e.status === 'err') return '<p class="wt-msg">Verlauf gerade nicht abrufbar. Zum erneuten Versuch zu- und wieder aufklappen.</p>' + link;
    const now = Math.floor((Date.now() + 36e5) / DAY), cur = Math.min(now, Math.floor((Date.parse(r.date) + 36e5) / DAY) || now), all = e.pts.filter(p => p[0] < cur || pc == null);
    if (pc != null) all.push([cur, pc]); // der aktuelle Wert von oben
    const date = (d, y) => new Date(d * DAY).toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: y ? 'numeric' : undefined, timeZone: 'UTC' });
    if (all.length < 3) return '<p class="wt-msg">Für diese Talsperre wird der Verlauf erst seit Ende Dezember 2026 aufgezeichnet. Die Kurve füllt sich jeden Tag um einen Wert.</p>' + link;
    const old = now - all[0][0], O = e.rain && now - cur < 3 ? WKAusblick.dam(r.id, all, e.rain) : null;
    const range = damRange && old > damRange ? (damRange === 30 && !O ? 92 : damRange) : 0, zoom = range === 30, tE = O ? O[O.length - 1][0] : now, tabs = old > 92 ? '<div class="wt-tabs" role="group" aria-label="Zeitraum">' + RANGE.filter(x => x[0] === 30 ? O : !x[0] || old > x[0]).map(x => '<button data-wt-range="' + x[0] + '" aria-pressed="' + (x[0] === range) + '">' + x[1] + '</button>').join('') + '</div>' : '';
    const t0 = range ? now - range : all[0][0], P = all.filter(p => p[0] >= t0), W = 360, top = 14, ch = 120, Hh = top + ch + 20;
    // beim Ausblick die Höhe auf den Bereich der Werte strecken, sonst 0 bis 100 %
    const ys = P.map(p => p[1]).concat(zoom ? O.flatMap(p => [p[1], p[3]]) : []), mid = (Math.max(...ys) + Math.min(...ys)) / 2, half = Math.max(5, (Math.max(...ys) - Math.min(...ys)) * 0.6);
    const hi = zoom ? mid + half : Math.max(100, ...ys), lo0 = zoom ? Math.max(0, mid - half) : 0;
    const x = d => ((d - t0) / (tE - t0) * W).toFixed(1), y = v => (top + (hi - v) / (hi - lo0) * ch).toFixed(1);
    // Lücken über 10 Tage nicht überbrücken
    const parts = L => { const o = []; let last = -99; for (const p of L) { if (p[0] - last > 10) o.push([]); o[o.length - 1].push(p); last = p[0]; } return o.filter(q => q.length > 1); };
    const line = q => 'M' + q.map(p => x(p[0]) + ' ' + y(p[1])).join('L');
    let g = '', tx = '';
    const st = hi - lo0 > 45 ? 20 : hi - lo0 > 22 ? 10 : 5, grid = zoom ? Array.from({ length: 21 }, (_, i) => i * st).filter(v => v > lo0 && v <= Math.min(hi, 105)) : [0, 50, 100];
    for (const v of grid) { g += '<line class="wt-grid" x1="0" x2="' + W + '" y1="' + y(v) + '" y2="' + y(v) + '"/>'; tx += (v ? '<text x="2" y="' + (+y(v) + 11) + '">' + v + ' %</text>' : ''); }
    const span = tE - t0, a = new Date(t0 * DAY), step = span > 800 ? 12 : span > 200 ? 3 : 1;
    if (span < 75) for (let d = now - 7 * Math.floor((now - t0) / 7); d <= tE; d += 7) { if (d > t0 && x(d) > 12 && x(d) < W - 12 && (span < 45 || (d - now) % 14 === 0)) g += '<text x="' + x(d) + '" y="' + (Hh - 4) + '" text-anchor="middle">' + (d === now ? 'heute' : new Date(d * DAY).toLocaleDateString('de-DE', { day: 'numeric', month: 'numeric', timeZone: 'UTC' })) + '</text>'; }
    else for (let m = step === 12 ? 12 : Math.floor(a.getUTCMonth() / step) * step + step; ; m += step) {
      const t = Date.UTC(a.getUTCFullYear(), m, 1), d = t / DAY; if (d >= tE) break;
      g += '<line class="wt-grid" x1="' + x(d) + '" x2="' + x(d) + '" y1="' + top + '" y2="' + (top + ch) + '"/>' + (x(d) < W - 30 ? '<text x="' + (+x(d) + 3) + '" y="' + (Hh - 4) + '">' + new Date(t).toLocaleDateString('de-DE', step === 12 ? { year: 'numeric', timeZone: 'UTC' } : { month: 'short', timeZone: 'UTC' }) + '</text>' : '');
    }
    const prev = range && !zoom ? parts(all.map(p => [p[0] + 365, p[1]]).filter(p => p[0] >= t0 && p[0] <= tE)) : [];
    const svg = '<svg viewBox="0 0 ' + W + ' ' + Hh + '" role="img" aria-label="Füllstand ' + esc(r.name) + ' seit ' + date(t0, true) + '">' + g +
      parts(P).map(q => '<path class="wt-area" d="' + line(q) + 'L' + x(q[q.length - 1][0]) + ' ' + y(lo0) + 'L' + x(q[0][0]) + ' ' + y(lo0) + 'Z"/>').join('') + (O ? fan(O, 1, 3, x, y, 'wt-f2') : '') +
      prev.map(q => '<path class="wt-prev" d="' + line(q) + '"/>').join('') + parts(P).map(q => '<path class="wt-line" d="' + line(q) + '"/>').join('') + (O ? '<line class="wt-now" x1="' + x(now) + '" x2="' + x(now) + '" y1="' + top + '" y2="' + (top + ch) + '"/><path class="wt-line wt-fc" d="' + line(O.map(p => [p[0], p[2]])) + '"/>' : '') + tx + '</svg>';
    const near = d => all.reduce((b, p) => Math.abs(p[0] - d) <= 5 && (!b || Math.abs(p[0] - d) < Math.abs(b[0] - d)) ? p : b, null);
    const lo = P.reduce((b, p) => p[1] < b[1] ? p : b), top1 = P.reduce((b, p) => p[1] > b[1] ? p : b), cmp = [[7, 'vor einer Woche'], [30, 'vor 30 Tagen'], [365, 'vor einem Jahr']].map(c => { const p = old >= c[0] - 5 && near(now - c[0]); return p ? c[1] + ' ' + fmt(p[1]) + ' %' : ''; }).filter(Boolean);
    let cap = (all[all.length - 1][0] === now ? 'Heute ' : 'Zuletzt ') + fmt(all[all.length - 1][1]) + ' %' + (cmp.length ? ', ' + cmp.join(', ') : '') + '. Im gezeigten Zeitraum am niedrigsten am ' + date(lo[0], span > 330) + ' (' + fmt(lo[1]) + ' %), am höchsten am ' + date(top1[0], span > 330) + ' (' + fmt(top1[1]) + ' %).';
    if (O) {
      const at = h => O.find(p => p[0] === O[0][0] + h);
      cap = 'Geschätzter Ausblick: in einer Woche ' + von(at(7)[1], at(7)[3]) + ' %, in 30 Tagen ' + von(at(30)[1], at(30)[3]) + ' % (Fläche), am ehesten etwa ' + fmt(at(30)[2]) + ' % (gepunktet). Gerechnet aus Verlauf, Jahreszeit und Regenvorhersage für 7 Tage. Was der Betreiber ablässt, ist nicht bekannt. ' + cap;
    }
    if (prev.length) cap += ' Gestrichelt: ein Jahr davor.';
    if (parts(P).length > 1) cap += ' In der Lücke liegen keine Werte vor.';
    if (hi > 101) cap += ' Über 100 %: Der Hochwasserschutzraum ist teilweise gefüllt.';
    return tabs + '<div class="wt-chart">' + svg + '</div><p class="wt-cap">' + esc(cap) + '</p>' + link;
  }

  function damsHtml(d) {
    const head = '<section class="sec wt"><div class="sec-h"><h2>Talsperren</h2><span>' + 'antippen für Verlauf' + '</span></div>';
    if (!d || !d.ok) return head + '<p class="wt-msg">Füllstände gerade nicht erreichbar.</p></section>';
    if (!d.list.length) return head + '<p class="wt-msg">Für diese Region sind noch keine Talsperrendaten eingebunden.</p></section>';
    const rows = (damAll ? d.list : d.list.slice(0, 5)).map(r => {
      damPos.set(r.id, r);
      const pc = damPc(r);
      const w = pc == null ? 0 : Math.max(0, Math.min(100, pc));
      const vol = r.volume_hm3 != null && r.capacity_hm3 != null ? fmt(r.volume_hm3, 1) + ' von ' + fmt(r.capacity_hm3, 1) + ' Mio. m³' : r.capacity_hm3 != null ? 'Stauraum ' + fmt(r.capacity_hm3, 1) + ' Mio. m³' : '';
      const meta = [kmTxt(r.dist) + ' entfernt', r.operator, r.date ? 'Stand ' + dDE(r.date) : ''].filter(Boolean).join(', ');
      const isOpen = open.has('dam-' + r.id), am = window.WKPegel ? WKPegel.damAmpel(pc) : null;
      return '<div class="wt-r"><button class="wt-rb" data-wt-dam="' + esc(r.id) + '" aria-expanded="' + isOpen + '"><span class="wt-rh"><span class="wt-rn">' + esc(r.name) + '</span><span class="wt-rp">' + (pc == null ? '–' : fmt(pc)) + '<small> %</small></span></span>' +
        '<span class="wt-bar" role="img" aria-label="' + esc(r.name) + ' zu ' + (pc == null ? 'unbekannt' : fmt(pc) + ' Prozent') + ' gefüllt"><i' + (am ? ' class="' + am.c + '"' : '') + ' style="width:' + w.toFixed(1) + '%"></i></span>' +
        '<span class="wt-rs">' + (am ? '<span class="wt-st amp ' + am.c + '">' + am.t + '</span>' + (vol ? ', ' : '<br>') : '') + esc(vol) + (vol ? '<br>' : '') + esc(meta) + '</span></button>' + (isOpen ? '<div class="wt-det">' + damHtml(r, pc) + '</div>' : '') + '</div>';
    }).join('');
    return head + '<p class="wt-msg">Antippen zeigt den Verlauf.</p><div class="wt-rl">' + rows + '</div>' + (!damAll && d.list.length > 5 ? '<button class="wt-more" data-wt-dams>Weitere anzeigen (' + (d.list.length - 5) + ')</button>' : '') + why('Grün: ab 70 % gefüllt, Gelb: 40 bis 70 %, Rot: unter 40 %. Füllstände nach Angaben der Betreiber, Entfernung bis 150 km vom Ort.') + '</section>';
  }

  // ---------- Klicks ----------
  function bind(rootEl, rerender) {
    rerenderFn = rerender;
    if (!rootEl || bound.has(rootEl)) return;
    bound.add(rootEl);
    rootEl.addEventListener('click', ev => {
      if (ev.target.closest('[data-wt-retry]')) { cache.clear(); part.clear(); window.dispatchEvent(new Event('wk-env-reload')); return; }
      const fv = ev.target.closest('[data-wt-fav]');
      if (fv) { // an anderen Orten neu laden, dort soll der Pegel auch erscheinen
        const id = fv.getAttribute('data-wt-fav'); WKPegel.toggleFav(id); cache.clear();
        if (rerenderFn) rerenderFn();
        const b = rootEl.querySelector('[data-wt-fav="' + id + '"]'); if (b) b.focus({ preventScroll: true });
        return;
      }
      const k = ev.target.closest('[data-wt-k]');
      if (k) { WKPegel.toggle(k.getAttribute('data-wt-k')); limit = STEP; if (rerenderFn) rerenderFn(); return; }
      if (ev.target.closest('[data-wt-more]')) { limit += 12; if (rerenderFn) rerenderFn(); return; }
      if (ev.target.closest('[data-wt-dams]')) { damAll = true; if (rerenderFn) rerenderFn(); return; }
      const rg = ev.target.closest('[data-wt-range]');
      if (rg) { damRange = +rg.getAttribute('data-wt-range'); if (rerenderFn) rerenderFn(); return; }
      const dm = ev.target.closest('[data-wt-dam]');
      if (dm) {
        const id = dm.getAttribute('data-wt-dam'), k = 'dam-' + id;
        if (open.has(k)) open.delete(k); else { open.add(k); loadDam(id, damPos.get(id)); }
        if (rerenderFn) rerenderFn();
        const b = rootEl.querySelector('[data-wt-dam="' + id + '"]'); if (b) b.focus({ preventScroll: true });
        return;
      }
      const b = ev.target.closest('[data-wt-st]');
      if (!b || !rootEl.contains(b)) return;
      const id = b.getAttribute('data-wt-st');
      if (open.has(id)) open.delete(id);
      else {
        open.add(id);
        const e = series.get(id);
        if (e && e.status === 'err') series.delete(id);
        loadSeries(id);
      }
      if (rerenderFn) rerenderFn();
    });
  }

  window.WKWater = { load, parts, bind };
})();

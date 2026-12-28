/* Wetter-Konsens – Luft & Atmosphäre (erweiterter Modus): Luftqualität, UV, Pollen, Luftdruck & Co., Ensemble-Wahrscheinlichkeiten */
(function () {
  'use strict';
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fmt = (v, d) => WK.fmt(v == null ? null : v, d);
  const num = v => (typeof v === 'number' && isFinite(v) ? v : null);
  const cap = s => String(s).replace(/^./, c => c.toUpperCase());
  const dk = (ts, off) => new Date((ts + off) * 1000).toISOString().slice(0, 10);
  const hm = (ts, off) => new Date((ts + off) * 1000).toISOString().slice(11, 16);
  const dayLabel = (d, today) => cap(WK.dayName(d, today));
  const dateShort = d => +d.slice(8, 10) + '.' + +d.slice(5, 7) + '.';

  const TTL = 30 * 60e3, TTL_ERR = 2 * 60e3;   // Zwischenspeicher pro Ort; nach Fehlern schon nach 2 Min. neu versuchen
  const cache = new Map();

  async function getJSON(url, ms = 20000) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms);
    try {
      const r = await fetch(url, { signal: ctl.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } finally { clearTimeout(t); }
  }
  // Index der laufenden Stunde (letzter Zeitpunkt <= jetzt)
  function nowIndex(times, now) {
    let i0 = 0;
    for (let i = 0; i < times.length; i++) if (times[i] <= now) i0 = i;
    return i0;
  }

  // ---------- Einstufungen ----------
  // Europäischer Luftqualitätsindex (EEA): Stufen und Farben wie bei der Europäischen Umweltagentur
  const AQI = [
    { max: 20, name: 'gut', col: '#50f0e6' },
    { max: 40, name: 'mittel', col: '#50ccaa' },
    { max: 60, name: 'mäßig', col: '#f0e641' },
    { max: 80, name: 'schlecht', col: '#ff5050' },
    { max: 100, name: 'sehr schlecht', col: '#960032' },
    { max: Infinity, name: 'extrem schlecht', col: '#7d2181' },
  ];
  // Grenzen der EEA-Stufen je Schadstoff in µg/m³ (gleiche sechs Stufen wie oben)
  const POLLUT = {
    pm2_5: { k: 'Feinstaub PM2,5', b: [10, 20, 25, 50, 75] },
    pm10: { k: 'Feinstaub PM10', b: [20, 40, 50, 100, 150] },
    nitrogen_dioxide: { k: 'Stickstoffdioxid', b: [40, 90, 120, 230, 340] },
    ozone: { k: 'Ozon', b: [50, 100, 130, 240, 380] },
  };
  const aqiStep = v => AQI.findIndex(s => v <= s.max);
  const pollStep = (k, v) => { const b = POLLUT[k].b; let i = 0; while (i < b.length && v > b[i]) i++; return i; };
  // UV-Index nach WHO
  const UV = [
    { max: 2.5, name: 'niedrig', col: '#3ea72d', tip: 'kein Schutz nötig' },
    { max: 5.5, name: 'mäßig', col: '#e6c700', tip: 'mittags Schatten suchen' },
    { max: 7.5, name: 'hoch', col: '#f18b00', tip: 'Sonnenschutz nötig' },
    { max: 10.5, name: 'sehr hoch', col: '#e53210', tip: 'mittags drinnen bleiben' },
    { max: Infinity, name: 'extrem', col: '#b567a4', tip: 'Aufenthalt im Freien meiden' },
  ];
  const uvStep = v => UV.find(s => v <= s.max);

  // Pollen (Open-Meteo/CAMS, Pollenkörner pro m³ Luft, Tageshöchstwert der Stundenwerte).
  // Schwellen angelehnt an die Belastungsklassen von DWD/Polleninformationsdienst:
  // Bäume vertragen mehr Körner bis zur Beschwerde als Gräser/Kräuter, Ambrosia wirkt schon in sehr kleinen Mengen.
  // b = [ab gering, ab mittel, ab hoch]
  const OM_POLLEN = [
    { id: 'alder_pollen', name: 'Erle', b: [1, 11, 51] },
    { id: 'birch_pollen', name: 'Birke', b: [1, 11, 51] },
    { id: 'grass_pollen', name: 'Gräser', b: [1, 6, 31] },
    { id: 'mugwort_pollen', name: 'Beifuß', b: [1, 6, 31] },
    { id: 'ragweed_pollen', name: 'Ambrosia', b: [1, 6, 11] },
  ];
  const POL_NAME = ['keine', 'gering', 'mittel', 'hoch'];
  const omPolLevel = (p, v) => v == null ? null : v >= p.b[2] ? 3 : v >= p.b[1] ? 2 : v >= p.b[0] ? 1 : 0;

  // DWD-Pollenflug: Reihenfolge nach Blühzeit, Anzeigenamen mit Umlauten
  const DWD_ORDER = ['Hasel', 'Erle', 'Esche', 'Birke', 'Graeser', 'Roggen', 'Beifuss', 'Ambrosia'];
  const DWD_NAME = { Graeser: 'Gräser', Beifuss: 'Beifuß' };
  const DWD_LEGEND = { '0': 'keine', '0-1': 'keine bis gering', '1': 'gering', '1-2': 'gering bis mittel', '2': 'mittel', '2-3': 'mittel bis hoch', '3': 'hoch' };
  const shortLeg = t => String(t == null ? '' : t).replace(/\s*Belastung$/i, '').replace(/geringe\b/g, 'gering').replace(/mittlere\b/g, 'mittel').replace(/hohe\b/g, 'hoch');
  const dwdVal = s => { s = String(s == null ? '' : s); if (!(s in DWD_LEGEND)) return null; const p = s.split('-').map(Number); return p.length > 1 ? (p[0] + p[1]) / 2 : p[0]; };

  const capeName = v => v < 300 ? 'kaum Gewitterenergie' : v < 1000 ? 'mäßige Gewitterenergie' : v < 2000 ? 'hohe Gewitterenergie' : 'sehr hohe Gewitterenergie';
  const dewName = v => v < 10 ? 'trockene Luft' : v < 16 ? 'angenehm' : v < 18 ? 'leicht schwül' : v < 21 ? 'schwül' : 'sehr schwül';
  const visName = km => km < 1 ? 'Nebel' : km < 5 ? 'diesig' : km < 20 ? 'mäßige Sicht' : 'gute Sicht';

  // ---------- Abruf ----------
  async function fetchAir(loc) {
    const j = await getJSON('https://air-quality-api.open-meteo.com/v1/air-quality?latitude=' + loc.lat + '&longitude=' + loc.lon +
      '&current=european_aqi,pm2_5,pm10,nitrogen_dioxide,ozone,uv_index' +
      '&hourly=european_aqi,uv_index,alder_pollen,birch_pollen,grass_pollen,mugwort_pollen,ragweed_pollen&forecast_days=4&timezone=auto&timeformat=unixtime');
    const off = j.utc_offset_seconds || 0, h = j.hourly || {}, T = h.time || [], now = Date.now() / 1000;
    const today = dk(now, off), tomorrow = dk(now + 86400, off), c = j.current || {};
    // Tageshöchstwert einer Stundenreihe (mit Uhrzeit)
    const dayMax = (arr, day) => {
      let best = null, at = null;
      (arr || []).forEach((v, i) => { v = num(v); if (v != null && dk(T[i], off) === day && (best == null || v > best)) { best = v; at = T[i]; } });
      return { v: best, at };
    };
    const uv = dayMax(h.uv_index, today), aq = dayMax(h.european_aqi, today);
    const pollen = OM_POLLEN.map(p => ({ id: p.id, name: p.name, today: dayMax(h[p.id], today).v, tomorrow: dayMax(h[p.id], tomorrow).v }));
    return {
      off, today,
      cur: { aqi: num(c.european_aqi), pm2_5: num(c.pm2_5), pm10: num(c.pm10), nitrogen_dioxide: num(c.nitrogen_dioxide), ozone: num(c.ozone), uv: num(c.uv_index) },
      aqiMax: aq.v, aqiMaxAt: aq.at, uvMax: uv.v, uvMaxAt: uv.at,
      pollen, pollenNA: pollen.every(p => p.today == null && p.tomorrow == null),
    };
  }

  async function fetchDwd(loc) {
    const j = await getJSON('data/pollen.json?t=' + Math.floor(Date.now() / 36e5), 10000);
    if (!j || !Array.isArray(j.regions) || !j.regions.length) return null;
    const k = Math.cos(loc.lat * Math.PI / 180);
    let best = null, bd = Infinity;
    for (const r of j.regions) {
      if (num(r.lat) == null || num(r.lon) == null || !r.pollen) continue;
      const d = Math.hypot(r.lat - loc.lat, (r.lon - loc.lon) * k) * 111.2;
      if (d < bd) { bd = d; best = r; }
    }
    // Weit weg von jeder DWD-Region (Ausland): nicht anzeigen
    if (!best || bd > 200) return null;
    const names = Object.keys(best.pollen).sort((a, b) => (DWD_ORDER.indexOf(a) + 1 || 99) - (DWD_ORDER.indexOf(b) + 1 || 99));
    return {
      // last_update = Stand der DWD-Meldung (updated ist nur der Zeitpunkt des Abrufskripts)
      updated: j.last_update || j.updated || null, legend: Object.assign({}, DWD_LEGEND, j.legend || {}),
      region: best.partregion_name || best.region_name || '', km: Math.round(bd),
      pollen: names.map(n => ({ name: DWD_NAME[n] || n, today: best.pollen[n].today, tomorrow: best.pollen[n].tomorrow })),
    };
  }

  async function fetchWx(loc) {
    const j = await getJSON('https://api.open-meteo.com/v1/forecast?latitude=' + loc.lat + '&longitude=' + loc.lon +
      '&hourly=pressure_msl,dew_point_2m,visibility,freezing_level_height,cape,snowfall_height,sunshine_duration' +
      '&daily=sunshine_duration,precipitation_hours&past_days=1&forecast_days=3&timezone=auto&timeformat=unixtime');
    const off = j.utc_offset_seconds || 0, h = j.hourly || {}, T = h.time || [], now = Date.now() / 1000;
    const i0 = nowIndex(T, now), at = (k, i) => num((h[k] || [])[i]);
    const today = dk(now, off), tomorrow = dk(now + 86400, off);
    // Luftdruck-Verlauf: 12 Std. zurück bis 36 Std. voraus
    const p = [];
    for (let i = Math.max(0, i0 - 12); i <= Math.min(T.length - 1, i0 + 36); i++) if (at('pressure_msl', i) != null) p.push([T[i], at('pressure_msl', i)]);
    // Höchste Gewitterenergie der nächsten 24 Std.
    let capeMax = null, capeAt = null;
    for (let i = i0; i < Math.min(T.length, i0 + 24); i++) { const v = at('cape', i); if (v != null && (capeMax == null || v > capeMax)) { capeMax = v; capeAt = T[i]; } }
    const d = j.daily || {}, di = day => (d.time || []).findIndex(t => dk(t, off) === day);
    const sun = day => { const i = di(day); return i < 0 ? null : { s: num((d.sunshine_duration || [])[i]), ph: num((d.precipitation_hours || [])[i]) }; };
    return {
      off, elev: num(j.elevation), now: T[i0],
      pres: at('pressure_msl', i0), pres3: i0 >= 3 ? at('pressure_msl', i0 - 3) : null,
      dew: at('dew_point_2m', i0), vis: at('visibility', i0), frz: at('freezing_level_height', i0), snow: at('snowfall_height', i0),
      cape: at('cape', i0), capeMax, capeAt, series: p,
      sunToday: sun(today), sunTomorrow: sun(tomorrow),
    };
  }

  async function fetchEns(loc) {
    // Gut 90 Mitglieder × 3 Größen × 168 Std.: etwa 240 kB, komprimiert unter 40 kB
    const j = await getJSON('https://ensemble-api.open-meteo.com/v1/ensemble?latitude=' + loc.lat + '&longitude=' + loc.lon +
      '&hourly=temperature_2m,precipitation,wind_gusts_10m&models=icon_seamless,ecmwf_ifs025&forecast_days=7&timezone=auto&timeformat=unixtime', 30000);
    const off = j.utc_offset_seconds || 0, h = j.hourly || {}, T = h.time || [];
    // Spalten heißen z. B. temperature_2m_icon_seamless_eps (Kontrolllauf) und temperature_2m_member01_icon_seamless_eps
    const mem = {}, models = {};
    for (const key of Object.keys(h)) {
      const m = key.match(/^(temperature_2m|precipitation|wind_gusts_10m)(?:_member(\d+))?_(.+)$/);
      if (!m) continue;
      const id = m[3] + ':' + (m[2] || '00');
      (mem[id] = mem[id] || { model: m[3] })[m[1]] = h[key];
    }
    const days = [...new Set(T.map(t => dk(t, off)))].slice(0, 7);
    const idx = {}; T.forEach((t, i) => { (idx[dk(t, off)] = idx[dk(t, off)] || []).push(i); });
    const out = days.map(day => ({ date: day, n: 0, c: { p1: [0, 0], p10: [0, 0], frost: [0, 0], gust: [0, 0] } }));
    const used = new Set();
    for (const id of Object.keys(mem)) {
      const M = mem[id];
      days.forEach((day, di) => {
        const ii = idx[day], o = out[di].c;
        // Nur Tage mit (fast) vollständigen Stundenwerten werten, sonst würde ein halber Tag zu wenig Regen ergeben
        const vals = k => (M[k] ? ii.map(i => num(M[k][i])).filter(v => v != null) : []);
        const P = vals('precipitation'), Tt = vals('temperature_2m'), G = vals('wind_gusts_10m'), full = a => a.length >= ii.length * 0.75 && a.length >= 6;
        if (full(P)) { const s = P.reduce((a, b) => a + b, 0); o.p1[1]++; o.p10[1]++; if (s >= 1) o.p1[0]++; if (s >= 10) o.p10[0]++; used.add(id); }
        if (full(Tt)) { o.frost[1]++; if (Math.min(...Tt) < 0) o.frost[0]++; used.add(id); }
        if (full(G)) { o.gust[1]++; if (Math.max(...G) >= 75) o.gust[0]++; used.add(id); }
      });
    }
    for (const id of used) models[mem[id].model] = (models[mem[id].model] || 0) + 1;
    const pct = a => a[1] ? Math.round(a[0] / a[1] * 100) : null;
    return {
      off, total: used.size, models,
      // n: Zahl der Läufe je Größe (ICON-EPS rechnet Böen z. B. nicht ganz 7 Tage voraus)
      days: out.map(d => ({ date: d.date, n: { p: d.c.p1[1], frost: d.c.frost[1], gust: d.c.gust[1] }, p1: pct(d.c.p1), p10: pct(d.c.p10), frost: pct(d.c.frost), gust: pct(d.c.gust) })),
    };
  }

  function load(loc) {
    const key = loc.id != null ? String(loc.id) : loc.lat + ',' + loc.lon, c = cache.get(key);
    if (c && Date.now() - c.t < c.ttl) return c.p;
    const entry = { t: Date.now(), ttl: TTL };
    entry.p = Promise.allSettled([fetchAir(loc), fetchDwd(loc), fetchWx(loc), fetchEns(loc)]).then(r => {
      const ok = (x, msg) => x.status === 'fulfilled' ? x.value : (console.warn('atmo', x.reason), { error: msg });
      const d = {
        t: Date.now(),
        air: ok(r[0], 'Luftqualität, UV und Pollen gerade nicht erreichbar. Später noch einmal versuchen.'),
        dwd: r[1].status === 'fulfilled' ? r[1].value : null,   // Datei fehlt oder ist leer: still weglassen
        wx: ok(r[2], 'Luftdruck und weitere Messgrößen gerade nicht erreichbar. Später noch einmal versuchen.'),
        ens: ok(r[3], 'Ensemble-Daten gerade nicht erreichbar. Später noch einmal versuchen.'),
      };
      if (d.air.error || d.wx.error || d.ens.error) entry.ttl = TTL_ERR;
      return d;
    });
    cache.set(key, entry);
    return entry.p;
  }

  // ---------- Darstellung ----------
  const sec = (title, hint, body) => '<section class="sec at-sec"><div class="sec-h"><h2>' + esc(title) + '</h2>' + (hint ? '<span>' + esc(hint) + '</span>' : '') + '</div>' + body + '</section>';
  const errP = msg => '<p class="muted at-err">' + esc(msg) + '</p>';
  const stat = (k, v, s, meter, col) => '<div class="stat"><div class="k">' + k + '</div><div class="v">' + v + '</div>' + (s ? '<div class="s">' + s + '</div>' : '') +
    (meter != null ? '<div class="meter"><i style="width:' + (meter > 0 ? Math.max(2, Math.min(100, meter)) : 0).toFixed(0) + '%;background:' + col + '"></i></div>' : '') + '</div>';
  const hourTxt = (ts, off) => +hm(ts, off).slice(0, 2) + ' Uhr';

  function airHtml(a) {
    if (a.error) return sec('Luftqualität', '', errP(a.error));
    const c = a.cur, v = c.aqi;
    let body = '';
    if (v != null) {
      const st = AQI[aqiStep(v)], pos = Math.min(100, v / 120 * 100);
      body += '<div class="at-aqi"><div class="at-aqi-n">' + fmt(v) + '</div><div class="at-aqi-t"><b>' + esc(cap(st.name)) + '</b>' +
        '<span>Europäischer Luftqualitätsindex jetzt</span></div></div>' +
        '<div class="at-scale" role="img" aria-label="Index ' + fmt(v) + ' auf der Skala von gut bis extrem schlecht">' +
        AQI.map(s => '<i style="background:' + s.col + '"></i>').join('') + '<b style="left:' + pos.toFixed(1) + '%"></b></div>' +
        '<div class="at-scale-k"><span>gut</span><span>mäßig</span><span>sehr schlecht</span></div>';
    } else body += errP('Für diesen Ort gibt es gerade keinen Luftqualitätsindex.');
    body += '<div class="stats at-stats">';
    for (const k of Object.keys(POLLUT)) {
      const x = c[k];
      if (x == null) { body += stat(POLLUT[k].k, '–', 'kein Wert'); continue; }
      const i = pollStep(k, x);
      body += stat(POLLUT[k].k, fmt(x, x < 10 ? 1 : 0) + ' <small>µg/m³</small>', esc(AQI[i].name), (i + 1) / 6 * 100, AQI[i].col);
    }
    if (a.uvMax != null) {
      const u = uvStep(a.uvMax);
      body += stat('UV-Index heute', 'bis ' + fmt(a.uvMax, a.uvMax < 3 ? 1 : 0),
        esc(u.name) + ', ' + esc(u.tip) + (a.uvMax >= 1 && a.uvMaxAt ? '<br>am stärksten gegen ' + hourTxt(a.uvMaxAt, a.off) : ''), a.uvMax / 11 * 100, u.col);
    } else body += stat('UV-Index heute', '–', 'kein Wert');
    if (a.aqiMax != null) {
      const st = AQI[aqiStep(a.aqiMax)];
      body += stat('Luft heute höchstens', fmt(a.aqiMax), esc(st.name) + (a.aqiMaxAt ? ', gegen ' + hourTxt(a.aqiMaxAt, a.off) : ''), a.aqiMax / 120 * 100, st.col);
    }
    body += '</div>';
    return sec('Luftqualität', 'Modell CAMS, Stundenwerte', body);
  }

  // Belastungsbalken: drei Stufen, halbe Stufen für DWD-Zwischenwerte wie „1-2“
  const lvBar = lv => '<span class="at-lv" aria-hidden="true">' + [1, 2, 3].map(n => '<i class="' + (lv >= n ? 'on' : lv >= n - 0.5 ? 'half' : '') + '"></i>').join('') + '</span>';
  const polCell = (lv, txt) => '<span class="at-pc">' + (lv == null ? '<span class="na">–</span>' : lvBar(lv) + '<span>' + esc(txt) + '</span>') + '</span>';
  const polHead = '<div class="at-prow at-phead"><span></span><span>heute</span><span>morgen</span></div>';

  function pollenHtml(a, dwd) {
    let body = '', hint = '';
    if (dwd) {
      hint = 'DWD' + (dwd.updated ? ', Stand ' + String(dwd.updated).replace(/^(\d{4})-(\d\d)-(\d\d).*$/, (m, y, mo, d) => +d + '.' + +mo + '.') : '');
      const rows = dwd.pollen.map(p => ({ name: p.name, t: dwdVal(p.today), m: dwdVal(p.tomorrow), tt: shortLeg(dwd.legend[p.today] || p.today), mt: shortLeg(dwd.legend[p.tomorrow] || p.tomorrow) }));
      const any = rows.some(r => (r.t || 0) > 0 || (r.m || 0) > 0);
      body += '<p class="at-note">Pollenflug-Gefahrenindex für ' + esc(dwd.region) + '.</p>';
      if (!any) body += '<p class="at-line">Heute und morgen meldet der DWD keinen Pollenflug.</p>';
      else body += '<div class="at-pol">' + polHead + rows.map(r =>
        '<div class="at-prow"><span class="at-pn">' + esc(r.name) + '</span>' + polCell(r.t, r.tt) + polCell(r.m, r.mt) + '</div>').join('') + '</div>';
    }
    // Modellwerte (Open-Meteo): ohne DWD Hauptquelle, mit DWD als Ergänzung
    let model = '';
    if (a.error) model = errP(dwd ? 'Modellwerte für Pollen gerade nicht erreichbar.' : a.error);
    else if (a.pollenNA) model = '<p class="at-line">Für diesen Ort rechnet das Pollenmodell nicht (nur Europa).</p>';
    else {
      const rows = OM_POLLEN.map((p, i) => ({ name: p.name, t: omPolLevel(p, a.pollen[i].today), m: omPolLevel(p, a.pollen[i].tomorrow), vt: a.pollen[i].today, vm: a.pollen[i].tomorrow }));
      if (rows.every(r => !r.t && !r.m)) model = '<p class="at-line">Gerade keine Pollensaison: Das Modell erwartet heute und morgen praktisch keine Pollen in der Luft.</p>';
      else {
        const txt = (lv, v) => POL_NAME[lv] + ' (' + fmt(v) + ')';
        model = '<div class="at-pol">' + polHead + rows.map(r =>
          '<div class="at-prow"><span class="at-pn">' + esc(r.name) + '</span>' + polCell(r.t, r.t == null ? '' : txt(r.t, r.vt)) + polCell(r.m, r.m == null ? '' : txt(r.m, r.vm)) + '</div>').join('') + '</div>' +
          '<p class="at-note">Tageshöchstwert in Pollenkörnern je m³ Luft.</p>';
      }
    }
    if (dwd) body += '<div class="at-sub"><h3>Modell</h3><span>CAMS über Open-Meteo</span></div>' + model;
    else { body += model; hint = 'Modell CAMS'; }
    return sec('Pollenflug', hint, body);
  }

  function pressureSvg(w) {
    const S = w.series;
    if (S.length < 6) return '';
    const W = 360, top = 16, ch = 70, Hh = top + ch + 34, t0 = S[0][0], t1 = S[S.length - 1][0];
    let lo = Math.min(...S.map(p => p[1])), hi = Math.max(...S.map(p => p[1]));
    if (hi - lo < 8) { const m = (hi + lo) / 2; lo = m - 4; hi = m + 4; }
    const x = t => ((t - t0) / (t1 - t0) * W).toFixed(1), y = v => (top + (hi - v) / (hi - lo) * ch).toFixed(1);
    const line = 'M' + S.map(p => x(p[0]) + ' ' + y(p[1])).join('L');
    const today = dk(w.now, w.off);
    let ticks = '';
    S.forEach((p, i) => {
      const t = hm(p[0], w.off);
      if (t === '00:00' && i > 0) ticks += '<line class="at-grid" x1="' + x(p[0]) + '" x2="' + x(p[0]) + '" y1="' + top + '" y2="' + (top + ch) + '"/>' +
        (i < S.length - 3 ? '<text x="' + (+x(p[0]) + 3) + '" y="' + (top + 9) + '">' + esc(dayLabel(dk(p[0], w.off), today)) + '</text>' : '');
      else if (+t.slice(0, 2) % 6 === 0 && i > 1 && i < S.length - 2) ticks += '<text x="' + x(p[0]) + '" y="' + (Hh - 3) + '" text-anchor="middle">' + t.slice(0, 2) + '</text>';
    });
    const anchor = i => i < 4 ? 'start' : i > S.length - 5 ? 'end' : 'middle';
    const ext = (i, above) => '<text class="at-ext" x="' + x(S[i][0]) + '" y="' + (+y(S[i][1]) + (above ? -6 : 15)).toFixed(1) + '" text-anchor="' + anchor(i) + '">' + fmt(S[i][1]) + '</text>';
    const nx = x(w.now), iMin = S.reduce((a, p, i) => p[1] < S[a][1] ? i : a, 0), iMax = S.reduce((a, p, i) => p[1] > S[a][1] ? i : a, 0);
    return '<div class="at-chart"><svg viewBox="0 0 ' + W + ' ' + Hh + '" role="img" aria-label="Luftdruck von 12 Stunden zurück bis 36 Stunden voraus, zwischen ' +
      fmt(S[iMin][1]) + ' und ' + fmt(S[iMax][1]) + ' Hektopascal">' +
      '<line class="at-grid" x1="0" x2="' + W + '" y1="' + (top + ch) + '" y2="' + (top + ch) + '"/>' + ticks +
      '<line class="at-now" x1="' + nx + '" x2="' + nx + '" y1="' + (top - 4) + '" y2="' + (top + ch) + '"/>' +
      '<text x="' + nx + '" y="' + (Hh - 3) + '" text-anchor="middle" class="at-strong">jetzt</text>' +
      '<path class="at-pline" d="' + line + '"/>' +
      ext(iMax, true) + (iMin !== iMax ? ext(iMin, false) : '') +
      '</svg><div class="at-chart-k">Luftdruck in hPa, 12 Std. zurück bis 36 Std. voraus</div></div>';
  }

  function wxHtml(w) {
    if (w.error) return sec('Luftdruck und Atmosphäre', '', errP(w.error));
    let b = '<div class="stats at-stats">';
    if (w.pres != null) {
      let s = 'Tendenz unbekannt';
      if (w.pres3 != null) {
        const d = w.pres - w.pres3, a = Math.abs(d);
        s = a < 0.5 ? 'gleichbleibend' : (a >= 3 ? 'stark ' : '') + (d > 0 ? 'steigend' : 'fallend');
        s += ', ' + (d > 0 ? '+' : '') + fmt(d, 1) + ' hPa in 3 Std.';
        if (d <= -1.5) s += '<br>Wetter wird oft unbeständiger';
        else if (d >= 1.5) s += '<br>Wetter beruhigt sich meist';
      }
      b += stat('Luftdruck', fmt(w.pres) + ' <small>hPa</small>', s);
    } else b += stat('Luftdruck', '–', 'kein Wert');
    b += stat('Taupunkt', w.dew != null ? fmt(w.dew, 1) + '°' : '–', w.dew != null ? dewName(w.dew) : '');
    const km = w.vis != null ? w.vis / 1000 : null;
    b += stat('Sichtweite', km != null ? fmt(km, km < 10 ? 1 : 0) + ' <small>km</small>' : '–', km != null ? visName(km) : '');
    b += stat('Gewitterenergie', w.capeMax != null ? fmt(w.capeMax) + ' <small>J/kg</small>' : '–',
      w.capeMax != null ? 'CAPE, höchster Wert der nächsten 24 Std.: ' + capeName(w.capeMax) + (w.capeMax >= 300 && w.capeAt ? ' gegen ' + hourTxt(w.capeAt, w.off) : '') : '',
      w.capeMax != null ? w.capeMax / 2500 * 100 : null, 'var(--warn)');
    const elev = w.elev;
    b += stat('Nullgradgrenze', w.frz != null ? fmt(Math.round(w.frz / 10) * 10) + ' <small>m</small>' : '–',
      w.frz != null ? (elev != null && w.frz <= elev ? 'am Ort unter 0 °C' : 'darüber ist es kälter als 0 °C') : '');
    b += stat('Schneefallgrenze', w.snow != null ? fmt(Math.round(w.snow / 10) * 10) + ' <small>m</small>' : '–',
      w.snow != null ? (elev != null && w.snow <= elev ? 'Ort liegt darüber: Niederschlag fällt als Schnee' : 'darüber fällt Niederschlag als Schnee') : '');
    const sunStat = (k, x) => {
      if (!x || x.s == null) return stat(k, '–', 'kein Wert');
      const hrs = x.s / 3600;
      return stat(k, fmt(hrs, hrs < 10 && hrs > 0 ? 1 : 0) + ' <small>Std.</small>', x.ph != null ? (x.ph ? fmt(x.ph) + ' Std. mit Niederschlag' : 'ohne Niederschlag') : '', hrs / 12 * 100, 'var(--sun)');
    };
    b += sunStat('Sonne heute', w.sunToday) + sunStat('Sonne morgen', w.sunTomorrow);
    b += '</div>' + pressureSvg(w);
    return sec('Luftdruck und Atmosphäre', elev != null ? 'Ort ' + fmt(elev) + ' m über dem Meer' : '', b);
  }

  const MODEL_NAME = m => /icon/.test(m) ? 'ICON-EPS (DWD)' : /ecmwf/.test(m) ? 'IFS-ENS (EZMW)' : m;
  function ensHtml(e) {
    const title = 'Wahrscheinlichkeiten';
    if (e.error) return sec(title, '', errP(e.error));
    if (!e.total || !e.days.length) return sec(title, '', errP('Für diesen Ort liegen keine Ensemble-Läufe vor.'));
    const parts = Object.keys(e.models).map(m => e.models[m] + ' von ' + MODEL_NAME(m));
    const today = dk(Date.now() / 1000, e.off);
    const cell = (p, kind) => p == null ? '<td class="at-na">–</td>' : p === 0 ? '<td class="at-z">0 %</td>' :
      '<td class="at-p ' + kind + (p >= 50 ? ' hi' : '') + '" style="--a:' + (p / 100 * 0.55).toFixed(2) + '">' + p + ' %</td>';
    const rows = e.days.map(d => '<tr><th scope="row">' + esc(dayLabel(d.date, today)) + '<small>' + dateShort(d.date) + '</small></th>' +
      cell(d.p1, 'r') + cell(d.p10, 'r') + cell(d.frost, 'r') + cell(d.gust, 's') + '</tr>').join('');
    // Hinweis, wo eine Größe auf deutlich weniger Läufen beruht
    const few = [['p', 'Regen'], ['frost', 'Frost'], ['gust', 'Sturmböen']].map(([k, name]) => {
      const ds = e.days.filter(d => d.n[k] && d.n[k] < e.total * 0.9);
      return ds.length ? name + ' für ' + ds.map(d => dayLabel(d.date, today)).join(', ') + ' nur aus ' + Math.min(...ds.map(d => d.n[k])) + ' Läufen' : '';
    }).filter(Boolean);
    return sec(title, 'aus Ensemble-Läufen',
      '<p class="at-note">So wahrscheinlich ist es an den einzelnen Tagen.</p>' +
      '<div class="at-ens-w"><table class="at-ens"><thead><tr><th scope="col">Tag</th><th scope="col">Regen<small>ab 1 mm</small></th><th scope="col">Viel Regen<small>ab 10 mm</small></th>' +
      '<th scope="col">Frost<small>unter 0 °C</small></th><th scope="col">Sturmböen<small>ab 75 km/h</small></th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      (few.length ? '<p class="at-note">' + esc(few.join('. ')) + '.</p>' : '') +
      '<details class="wt-why"><summary>Erklärung und Quellen</summary><p class="at-note">Gerechnet aus ' + e.total + ' Ensemble-Mitgliedern: ' + esc(parts.join(' und ')) + '. Jedes Mitglied ist ein leicht veränderter Modelllauf. Der Anteil der Läufe, die ein Ereignis zeigen, ist die Chance dafür.</p></details>');
  }

  // Kurzfassung je Bereich für die zugeklappte Zeile: { say, c } mit c = Ampelfarbe g, y, r
  const NA = { say: 'gerade nicht erreichbar' };
  function airSay(a) {
    if (a.error) return NA;
    const v = a.cur.aqi, i = v == null ? -1 : aqiStep(v);
    return { c: i < 0 ? null : i < 2 ? 'g' : i < 3 ? 'y' : 'r', say: [i < 0 ? 'kein Luftindex' : 'Luft ' + AQI[i].name, a.uvMax != null ? 'UV heute ' + uvStep(a.uvMax).name : ''].filter(Boolean).join(', ') };
  }
  function pollenSay(a, dwd) {
    let L = dwd ? dwd.pollen.map(p => ({ n: p.name, v: dwdVal(p.today), t: shortLeg(dwd.legend[p.today] || p.today) })) : [];
    if (!L.some(p => p.v != null)) { // ohne DWD-Werte das Modell
      if (a.error) return NA;
      if (a.pollenNA) return { say: 'keine Werte für diesen Ort' };
      L = OM_POLLEN.map((p, i) => { const v = omPolLevel(p, a.pollen[i].today); return { n: p.name, v, t: POL_NAME[v] }; });
    }
    L = L.filter(p => p.v > 0).sort((x, y) => y.v - x.v);
    if (!L.length) return { c: 'g', say: 'Heute keine Pollen' };
    return { c: L[0].v >= 2.5 ? 'r' : L[0].v >= 1.5 ? 'y' : 'g', say: L.slice(0, 2).map(p => p.n + ' ' + p.t).join(', ') + (L.length > 2 ? ' und ' + (L.length - 2) + ' mehr' : '') };
  }
  function wxSay(w) {
    if (w.error || w.pres == null) return NA;
    const d = w.pres3 != null ? w.pres - w.pres3 : null;
    return { say: 'Luftdruck ' + fmt(w.pres) + ' hPa' + (d == null ? '' : Math.abs(d) < 0.5 ? ', gleichbleibend' : d > 0 ? ', steigend' : ', fallend') };
  }
  function ensSay(e) {
    if (e.error || !e.total || !e.days.length) return NA;
    const today = dk(Date.now() / 1000, e.off), top = k => e.days.reduce((m, d) => d[k] != null && (!m || d[k] > m[k]) ? d : m, null);
    const one = (k, n) => { const d = top(k); return d && d[k] >= 20 ? n + ' ' + dayLabel(d.date, today).replace(/^(Heute|Morgen)$/, x => x.toLowerCase()) + ' ' + d[k] + ' %' : ''; };
    return { say: [one('gust', 'Sturmböen'), one('p1', 'Regen'), one('frost', 'Frost')].filter(Boolean).slice(0, 2).join(', ') || 'weder Regen noch Frost oder Sturm wahrscheinlich' };
  }

  function parts(data) {
    const p = (id, title, say, fn, ...a) => {
      if (!data) return { id, title, say: 'lädt …', html: '<p class="muted at-wait">Lädt …</p>' };
      try { return { id, title, ...say(...a), html: fn(...a) }; } catch (e) { console.warn('atmo', e); return { id, title, ...NA, html: errP('Dieser Teil ist gerade nicht verfügbar.') }; }
    };
    const d = data || {};
    return [p('e-air', 'Luftqualität und UV', airSay, airHtml, d.air), p('e-pollen', 'Pollenflug', pollenSay, pollenHtml, d.air, d.dwd),
      p('e-ens', 'Regen, Frost und Sturm 7 Tage', ensSay, ensHtml, d.ens), p('e-wx', 'Luftdruck, Sicht und Sonne', wxSay, wxHtml, d.wx)];
  }

  window.WKAtmo = { load, parts };
})();
